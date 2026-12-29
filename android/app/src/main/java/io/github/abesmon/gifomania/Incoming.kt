package io.github.abesmon.gifomania

import android.content.Context
import android.content.Intent
import android.graphics.ImageDecoder
import android.graphics.drawable.Drawable
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import io.github.abesmon.gifomania.links.LinkResolver
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.File
import java.io.IOException
import kotlin.coroutines.coroutineContext

internal sealed interface Incoming {
    data class Attachment(val uri: Uri) : Incoming
    data class Link(val url: HttpUrl) : Incoming
}

private val urlPattern = Regex("""https?://[^\s<>"\u0000-\u001f]+""", RegexOption.IGNORE_CASE)
internal const val MAX_ITEMS = 20

internal fun sharedLinks(text: String): List<HttpUrl> = urlPattern.findAll(text.take(64 * 1024)).mapNotNull {
    var url = it.value.trimEnd('.', ',', '!', ';', ':', '…', '»', '”', '\'', ']', '}')
        .replace("\\&", "&").replace("&amp;", "&")
    if (url.endsWith(')') && url.count { c -> c == ')' } > url.count { c -> c == '(' }) url = url.dropLast(1)
    if ('\\' in url || url.length > 8192) return@mapNotNull null
    url.toHttpUrlOrNull()?.let { parsed ->
        when {
            parsed.isHttps -> parsed
            parsed.port == 80 -> parsed.newBuilder().scheme("https").port(443).build()
            else -> null
        }
    }
}.distinct().take(MAX_ITEMS + 1).toList()

internal fun receive(intent: Intent): List<Incoming> {
    if (intent.action !in listOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return emptyList()
    val many = intent.action == Intent.ACTION_SEND_MULTIPLE
    val uris = linkedSetOf<Uri>()
    val texts = mutableListOf<CharSequence>()
    if (many) {
        IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
            ?.take(MAX_ITEMS + 1)?.let(uris::addAll)
        intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.take(MAX_ITEMS + 1)?.let(texts::addAll)
    } else {
        IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(uris::add)
    }
    intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.let(texts::add)
    intent.data?.let(uris::add)
    intent.clipData?.let { clip ->
        repeat(minOf(clip.itemCount, MAX_ITEMS + 1)) { index ->
            val item = clip.getItemAt(index)
            item.uri?.let(uris::add)
            item.text?.let(texts::add)
        }
    }
    // A photo caption might contain someone else's URL. Do not fetch it as well.
    val files = uris.filter { it.scheme == "content" }.map(Incoming::Attachment)
    if (files.isNotEmpty()) return files
    val links = uris.filter { it.scheme in listOf("http", "https") }.map { it.toString() } + texts
    val urls = links.asSequence().flatMap { sharedLinks(it.toString()) }.distinct().take(MAX_ITEMS + 1).toList()
    // A sender can supply a text caption and put the link only in EXTRA_HTML_TEXT.
    return urls.ifEmpty { sharedLinks(intent.getStringExtra(Intent.EXTRA_HTML_TEXT).orEmpty()) }.map(Incoming::Link)
}

internal data class ImportedImage(
    val file: File, val name: String, val source: String, val drawable: Drawable, val width: Int, val height: Int
)

private fun Context.copyAttachment(uri: Uri, file: File, active: () -> Boolean): String {
    val authority = uri.authority?.substringAfterLast('@')
    if (uri.scheme != "content" || authority.isNullOrBlank() || authority == "$packageName.media")
        throw Problem("Выберите картинку из другого приложения.")
    val name = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }.getOrNull()
    val input = contentResolver.openInputStream(uri) ?: throw IOException()
    if (!input.use { stageImage(it, -1, file, active) })
        throw Problem("Поддерживаются GIF, JPEG, PNG, WebP и AVIF.")
    return name ?: "Картинка"
}

private val invalidName = Regex("""[\p{Cc}\p{Cf}<>:"/\\|?*]""")

internal suspend fun Context.prepareImage(input: Incoming, target: File, resolver: LinkResolver): ImportedImage {
    val context = coroutineContext
    val (name, source) = when (input) {
        is Incoming.Attachment -> copyAttachment(input.uri, target) { context.isActive } to "С устройства"
        is Incoming.Link -> {
            val resolved = resolver.download(input.url, target)
            resolved.pathSegments.last() to resolver.label(resolved)
        }
    }
    context.ensureActive()
    val header = ByteArray(12)
    java.io.DataInputStream(target.inputStream()).use { it.readFully(header) }
    val extension = imageExtension(header)
        ?: throw Problem("Неизвестный формат картинки.")
    val clean = name.substringAfterLast('/').substringAfterLast('\\').substringBeforeLast('.')
        .replace(invalidName, "").trim(' ', '.').take(110).ifBlank { "Картинка" }
    var width = 0
    var height = 0
    val picture = ImageDecoder.decodeDrawable(ImageDecoder.createSource(target)) { decoder, info, _ ->
        width = info.size.width
        height = info.size.height
        if (maxOf(width, height) > (if (info.isAnimated) 8192 else 16384) || width.toLong() * height > 64_000_000 ||
            (info.isAnimated && width.toLong() * height > 24_000_000))
            throw Problem("У картинки слишком большое разрешение.")
        decoder.limit(if (info.isAnimated) 800 else 1280, info)
    }
    return ImportedImage(target, "$clean.$extension", source, picture, width, height)
}
