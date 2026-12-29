package io.github.abesmon.gifomania

import android.content.ClipData
import android.content.ClipDescription
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.drawable.Drawable
import android.net.Uri
import android.util.LruCache
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import kotlin.math.max

class Outgoing(val uri: Uri, item: Reaction) {
    private val type = item.mime
    val description = ClipDescription(item.filename, arrayOf(type))
    val clip get() = ClipData(description, ClipData.Item(uri))

    fun share(context: Context) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = this@Outgoing.type
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = clip
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, "Поделиться")
        if (context !is android.app.Activity) chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(chooser)
    }
}

internal fun ImageDecoder.limit(maxSide: Int, info: ImageDecoder.ImageInfo) {
    val size = info.size
    val factor = max(size.width, size.height).toFloat() / maxSide
    if (factor > 1f) setTargetSize(max(1, (size.width / factor).toInt()), max(1, (size.height / factor).toInt()))
}

class MediaCache(
    private val context: Context,
    private val server: Server,
    private val expired: (Throwable) -> Unit
) {
    private val originals = File(context.cacheDir, "outgoing/${server.account.instance}")
    private val previews = File(context.cacheDir, "thumbs/${server.account.instance}")
    private val locks = Array(32) { Mutex() }
    private val work = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val thumbnails = object : LruCache<String, Bitmap>(16 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }
    @Volatile private var closed = false

    // The file only becomes shareable after a complete download. A finger-down
    // prefetch and a later drag, preview or keyboard commit can share one file.
    private suspend fun file(item: Reaction, preview: Boolean): File = withContext(Dispatchers.IO) {
        val target = if (preview) File(previews, "${item.id}.webp") else File(originals, "${item.id}.${item.suffix}")
        locks[target.name.hashCode() and 31].withLock {
            if (closed) throw CancellationException()
            if (target.isFile && (if (preview) target.length() > 0 else target.length() == item.size)) {
                target.setLastModified(System.currentTimeMillis())
                return@withLock target
            }
            val dir = target.parentFile!!
            dir.mkdirs()
            val temp = File.createTempFile("part", ".tmp", dir)
            try {
                server.download(item, preview, temp)
                ensureActive()
                if (closed) throw CancellationException()
                if (!temp.renameTo(target)) throw IOException()
            } catch (error: Problem) {
                if (error.expired) withContext(Dispatchers.Main) { expired(error) }
                throw error
            } finally {
                temp.delete()
            }
            target
        }
    }

    suspend fun thumbnail(item: Reaction): Bitmap {
        thumbnails.get(item.id)?.let { return it }
        val preview = file(item, preview = true)
        return withContext(Dispatchers.IO) {
            val image = ImageDecoder.decodeBitmap(ImageDecoder.createSource(preview)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.limit(480, info)
            }
            if (!closed) thumbnails.put(item.id, image)
            image
        }
    }

    suspend fun display(item: Reaction, edge: Int): Drawable {
        val original = file(item, preview = false)
        return withContext(Dispatchers.IO) {
            ImageDecoder.decodeDrawable(ImageDecoder.createSource(original)) { decoder, info, _ ->
                decoder.limit(edge.coerceIn(240, 1600), info)
            }
        }
    }

    suspend fun prepare(item: Reaction): Outgoing {
        val original = file(item, preview = false)
        if (closed) throw CancellationException()
        val uri = FileProvider.getUriForFile(context, context.packageName + ".media", original, item.filename)
        return Outgoing(uri, item)
    }

    fun trim() {
        work.launch {
            evict(originals, 256L * 1024 * 1024)
            evict(previews, 80L * 1024 * 1024)
        }
    }

    private fun evict(dir: File, budget: Long) {
        val now = System.currentTimeMillis()
        var size = 0L
        for (file in dir.listFiles().orEmpty().sortedByDescending { it.lastModified() }) {
            val age = now - file.lastModified()
            // Give recently granted recipients time to finish reading.
            if (age < 10 * 60_000L) size += file.length()
            else if (file.extension == "tmp" || age > 7 * 24 * 3600_000L || size + file.length() > budget) file.delete()
            else size += file.length()
        }
    }

    fun close() {
        closed = true
        work.cancel()
        thumbnails.evictAll()
    }
}
