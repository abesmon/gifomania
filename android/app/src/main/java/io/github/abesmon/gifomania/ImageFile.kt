package io.github.abesmon.gifomania

import java.io.File
import java.io.InputStream
import java.io.InterruptedIOException

// Server MAX_FILE_MB can be set to at most 100. Decode a smaller preview separately.
private const val MAX_BYTES = 100L * 1024 * 1024

internal fun imageExtension(header: ByteArray): String? {
    if (header.size < 12) return null
    val bytes = String(header, 0, 12, Charsets.ISO_8859_1)
    return when {
        bytes.startsWith("GIF87a") || bytes.startsWith("GIF89a") -> "gif"
        bytes.startsWith("\u00ff\u00d8\u00ff") -> "jpg"
        bytes.startsWith("\u0089PNG\r\n\u001a\n") -> "png"
        bytes.startsWith("RIFF") && bytes.startsWith("WEBP", 8) -> "webp"
        bytes.startsWith("ftypavif", 4) -> "avif"
        else -> null
    }
}

// Only this private copy can be uploaded. Never re-open a mutable content URI or
// re-download a link after the user approved the preview.
internal fun stageImage(input: InputStream, expected: Long, target: File, active: () -> Boolean): Boolean {
    if (expected > MAX_BYTES) throw Problem("Файл больше 100 МБ.")
    val buffer = ByteArray(32 * 1024)
    var total = 0
    while (total < 12) {
        val n = input.read(buffer, total, 12 - total)
        if (n <= 0) return false
        total += n
    }
    if (imageExtension(buffer) == null) return false
    if (!active()) throw InterruptedIOException()
    target.outputStream().use { output ->
        output.write(buffer, 0, total)
        while (true) {
            if (!active()) throw InterruptedIOException()
            val n = input.read(buffer)
            if (n < 0) break
            total += n
            if (total > MAX_BYTES) throw Problem("Файл больше 100 МБ.")
            output.write(buffer, 0, n)
        }
    }
    if (expected > 0 && total.toLong() != expected) throw Problem("Не удалось получить файл целиком.")
    return true
}
