package io.github.abesmon.gifomania

import android.content.ContentResolver
import android.graphics.drawable.AnimatedImageDrawable
import android.net.Uri
import android.provider.OpenableColumns
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ProgressBar
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream

fun MainActivity.preview(item: Reaction) {
    val media = library.media ?: return
    val dialog = openSheet(item.title)
    val content = dialog.content
    val stage = content.put(FrameLayout(this).apply {
        background = box(bg, 16)
        clipToOutline = true
    }, MATCH, (resources.configuration.screenHeightDp * .39f).toInt().coerceIn(165, 390))
    val image = stage.layer(ImageView(this).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        contentDescription = item.title
        if (item.kind == "sticker") pad(12)
    })
    val loading = stage.layer(ProgressBar(this), 34, 34)
    val details = listOf(item.category, item.suffix.uppercase(), "${item.width} × ${item.height}",
        if (item.size > 1024 * 1024) "%.1f МБ".format(item.size / 1048576f) else "${(item.size + 1023) / 1024} КБ")
    content.put(label(details.joinToString("   ·   "), 13, muted), top = 12)
    if (item.description.isNotBlank()) content.put(label(item.description, 15).apply { maxLines = 4 }, top = 12)
    val tags = listOf(item.emoji, item.vibe, item.tags.joinToString("   ") { "#$it" }).filter { it.isNotBlank() }
    if (tags.isNotEmpty()) content.put(label(tags.joinToString("   "), 14, violet).apply { maxLines = 3 }, top = 9)
    val error = content.put(label("", 14, coral), top = 12)
    error.isVisible = false
    val buttons = content.put(row(), top = 17)
    val send = buttons.put(action("Поделиться", Icon.SHARE, true) {}, 0, 50, 1f)
    var sharing: Job? = null
    send.setOnClickListener {
        if (sharing?.isActive == true) return@setOnClickListener
        sharing = lifecycleScope.launch {
            try {
                send.alpha = .5f
                val outgoing = media.prepare(item)
                if (dialog.isShowing) outgoing.share(this@preview)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error.text = e.readable()
                error.isVisible = true
            } finally { send.alpha = 1f }
        }
    }
    var liked = item.favorite
    val heart = buttons.put(Glyph(this, Icon.HEART, ink, 23), 50, 50, start = 10)
    fun showHeart() {
        heart.symbol = if (liked) Icon.LIKED else Icon.HEART
        heart.tint = if (liked) coral else ink
        heart.contentDescription = if (liked) "Убрать из избранного" else "В избранное"
    }
    showHeart()
    heart.clickableBox(raised, 15) {
        heart.isEnabled = false
        lifecycleScope.launch {
            try {
                val next = library.update { it.edit(item, JSONObject().put("favorite", !liked)) }
                liked = next.favorite
                showHeart()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                notice(e.readable())
            } finally { heart.isEnabled = true }
        }
    }
    if (library.state.value.catalog?.folders?.isNotEmpty() == true) {
        buttons.put(icon(Icon.FOLDER, "Подборки", ink, 22) {}, 50, 50, start = 10)
            .clickableBox(raised, 15) { organize(item) }
    }
    val display = lifecycleScope.launch {
        try {
            image.setImageBitmap(media.thumbnail(item))
            val full = media.display(item, resources.displayMetrics.widthPixels)
            image.setImageDrawable(full)
            (full as? AnimatedImageDrawable)?.start()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            error.text = if (e is android.graphics.ImageDecoder.DecodeException)
                "Телефон не может показать оригинал. Его можно отправить файлом." else e.readable()
            error.isVisible = true
        } finally { loading.isVisible = false }
    }
    dialog.setOnDismissListener {
        display.cancel()
        sharing?.cancel()
        (image.drawable as? AnimatedImageDrawable)?.stop()
    }
    dialog.show()
}

private fun MainActivity.organize(item: Reaction) {
    val catalog = library.state.value.catalog ?: return
    val dialog = openSheet("В подборки")
    val data = catalog.items.find { it.id == item.id } ?: item
    dialog.content.put(label(item.title, 15, muted).oneLine())
    catalog.folders.forEach { folder ->
        val line = dialog.content.put(row(), MATCH, 50, top = 6)
        line.pad(13, 0)
        line.put(Glyph(this, Icon.FOLDER, folder.tint, 22), 23, 23)
        line.put(label(folder.name).oneLine(), 0, WRAP, 1f, start = 11)
        val check = line.put(Glyph(this, Icon.CHECK, lime, 21), 24, 24)
        var selected = folder.id in data.folders
        check.isVisible = selected
        line.isSelected = selected
        line.clickableBox(raised, 13) {
            line.isEnabled = false
            lifecycleScope.launch {
                try {
                    library.update { it.membership(item.id, folder.id, !selected) }
                    selected = !selected
                    check.isVisible = selected
                    line.isSelected = selected
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    notice(e.readable())
                } finally { line.isEnabled = true }
            }
        }
    }
    dialog.content.put(action("Готово", Icon.CHECK, true) { dialog.dismiss() }, top = 20)
    dialog.show()
}

internal class UploadBody(
    private val type: String?,
    private val size: Long,
    private val open: () -> InputStream?,
    private val progress: (Int) -> Unit
) : RequestBody() {
    override fun contentType() = (type ?: "application/octet-stream").toMediaTypeOrNull()
    override fun isOneShot() = true
    override fun writeTo(sink: BufferedSink) {
        val source = open() ?: throw IOException()
        source.use {
            val bytes = ByteArray(64 * 1024)
            var written = 0L
            var previous = -1
            while (true) {
                val length = it.read(bytes)
                if (length < 0) break
                sink.write(bytes, 0, length)
                written += length
                if (size > 0) {
                    val percent = (written * 100 / size).coerceAtMost(99).toInt()
                    if (percent != previous) progress(percent)
                    previous = percent
                }
            }
            progress(100)
        }
    }
}

fun MainActivity.sendFiles(files: List<Uri>, folder: String?) {
    val owner = library.state.value.account ?: return
    val dialog = openSheet("Загрузка файлов")
    val caption = dialog.content.put(label("Подготовка…", 15))
    val progress = dialog.content.put(ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
        max = files.size * 100
        isIndeterminate = true
    }, MATCH, 14, top = 16)
    val status = dialog.content.put(label("", 14, muted), top = 12)
    dialog.content.put(action("Свернуть") { dialog.dismiss() }, top = 16)
    dialog.show()
    lifecycleScope.launch {
        var added = 0
        var repeats = 0
        var failed = 0
        var lastError: String? = null
        var current = -1
        try {
            for ((index, uri) in files.withIndex()) {
                current = index
                if (library.state.value.account !== owner) return@launch
                val label = getString(R.string.upload_progress, index + 1, files.size)
                caption.text = label
                try {
                    val (name, size, type) = withContext(Dispatchers.IO) {
                        require(uri.scheme == ContentResolver.SCHEME_CONTENT)
                        val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
                        val (filename, length) = contentResolver.query(uri, columns, null, null, null)?.use {
                            if (it.moveToFirst()) (it.getString(0) ?: "reaction") to it.getLong(1) else null
                        } ?: ("reaction" to 0L)
                        Triple(filename, length, contentResolver.getType(uri))
                    }
                    if (library.state.value.account !== owner) return@launch
                    status.text = name
                    progress.isIndeterminate = size <= 0
                    val body = UploadBody(type, size, { contentResolver.openInputStream(uri) }) { percent ->
                        progress.post {
                            if (current != index || !dialog.isShowing) return@post
                            caption.text = if (percent == 100) "Сервер обрабатывает файл…" else "$label · $percent%"
                            progress.progress = index * 100 + percent
                        }
                    }
                    val fresh = library.update(refreshAfter = false) { it.upload(name, body, folder) }
                    if (fresh) added++ else repeats++
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    failed++
                    lastError = error.readable()
                }
                progress.isIndeterminate = false
                progress.progress = (index + 1) * 100
            }
        } finally {
            current = -1
            if (library.state.value.account === owner) library.refresh(force = true)
        }
        val result = listOfNotNull("Добавлено $added", if (repeats > 0) "повторов $repeats" else null,
            if (failed > 0) "ошибок $failed" else null).joinToString(", ")
        if (dialog.isShowing) dialog.dismiss()
        notice(if (lastError == null) result else "$result. $lastError")
    }
}
