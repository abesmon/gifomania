package io.github.abesmon.gifomania

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.descendants
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import java.io.File

private val first = Uri.parse("content://io.github.abesmon.gifomania.debug.test.picture/first")
private val second = Uri.parse("content://io.github.abesmon.gifomania.debug.test.picture/second")

private fun Intent.target(context: Context) = apply {
    setClass(context, ImportActivity::class.java)
    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}

private fun ImportActivity.tap(label: String) {
    val views = findViewById<ViewGroup>(android.R.id.content).descendants
    val text = views.filterIsInstance<TextView>().first { it.text.toString() == label && it.isShown }
    assertTrue((text.parent as View).performClick())
}

private fun ImportActivity.caption() =
    findViewById<ViewGroup>(android.R.id.content).descendants.filterIsInstance<EditText>().single()

private suspend fun ActivityScenario<ImportActivity>.ready(index: Int = 0): ImportedImage {
    lateinit var model: ImportModel
    onActivity { model = ViewModelProvider(it)[ImportModel::class.java] }
    val state = withTimeout(10_000) {
        model.state.first { it.index == index && (it.image != null || it.error != null) }
    }
    InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    return checkNotNull(state.image) { state.error.orEmpty() }
}

// Run only in a disposable signed-in debug session created by verify-device.mjs.
internal suspend fun verifyIncoming(context: Context) {
    val library = context.library
    val initial = library.state.value.catalog!!
    val server = Server(library.state.value.account!!)
    val folder = initial.folders.single()
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "image/png"
        putExtra(Intent.EXTRA_STREAM, first)
        putExtra(Intent.EXTRA_TEXT, "https://caption.invalid/private")
        clipData = ClipData.newRawUri("photo", first)
    }
    assertEquals(listOf(Incoming.Attachment(first)), receive(send))
    assertEquals(listOf(Incoming.Attachment(first)), receive(Intent(Intent.ACTION_SEND).apply { clipData = send.clipData }))
    assertTrue(receive(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, Uri.parse("file:///private"))).isEmpty())
    assertEquals(1, receive(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "Смотри https://example.org/hi.png")).size)
    val html = Intent(Intent.ACTION_SEND).apply {
        putExtra(Intent.EXTRA_TEXT, "Фото")
        putExtra(Intent.EXTRA_HTML_TEXT, """<a href="https://example.org/photo.png">Фото</a>""")
    }
    assertEquals("https://example.org/photo.png", (receive(html).single() as Incoming.Link).url.toString())
    val batch = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
        type = "image/*"
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, arrayListOf(first, second))
    }
    assertEquals(2, receive(batch).size)
    ActivityScenario.launch<ImportActivity>(batch.target(context)).use { scenario ->
        val discarded = scenario.ready().file
        scenario.onActivity { it.tap("Пропустить") }
        assertNotEquals(discarded, scenario.ready(1).file)
        assertFalse(discarded.exists())
        scenario.onActivity { it.tap("Пропустить") }
    }
    // Some share sheets deliver a second intent to the already visible activity.
    ActivityScenario.launch<ImportActivity>(send.target(context)).use { scenario ->
        val previous = scenario.ready()
        scenario.onActivity { activity ->
            activity.caption().setText("Первое фото")
            val next = Intent(send).putExtra(Intent.EXTRA_STREAM, second).apply { clipData = null }
            InstrumentationRegistry.getInstrumentation().callActivityOnNewIntent(activity, next)
        }
        assertNotEquals(previous.file, scenario.ready().file)
        assertFalse(previous.file.exists())
        scenario.onActivity {
            assertEquals("", it.caption().text.toString())
            it.tap("Отмена")
        }
    }
    assertEquals(initial.items.size, Catalog.parse(server.fetchCatalog()).items.size)
    lateinit var staged: ByteArray
    send.putExtra("folder", folder.id)
    ActivityScenario.launch<ImportActivity>(send.target(context)).use { scenario ->
        val image = scenario.ready()
        staged = image.file.readBytes()
        assertEquals("picture.png", image.name)
        assertEquals(120, image.width)
        scenario.onActivity { it.caption().setText("Сторонняя картинка") }
        scenario.recreate()
        assertEquals(image.file, scenario.ready().file)
        assertEquals(initial.items.size, Catalog.parse(server.fetchCatalog()).items.size)
        scenario.onActivity {
            assertEquals("Сторонняя картинка", it.caption().text.toString())
            it.tap("Сохранить")
        }
        withTimeout(15_000) {
            library.state.first { current -> current.catalog?.items?.any { it.title == "Сторонняя картинка" } == true }
        }
    }
    val result = Catalog.parse(server.fetchCatalog())
    assertEquals(initial.items.size + 1, result.items.size)
    val saved = result.items.single { it.title == "Сторонняя картинка" }
    assertEquals(listOf(folder.id), saved.folders)
    val copy = File.createTempFile("saved-", ".png", context.cacheDir)
    try {
        server.download(saved, false, copy)
        assertArrayEquals(staged, copy.readBytes())
    } finally {
        copy.delete()
    }
    assertTrue(File(context.cacheDir, "incoming").listFiles().isNullOrEmpty())
}
