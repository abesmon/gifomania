package io.github.abesmon.gifomania

import android.content.Intent
import android.graphics.drawable.AnimatedImageDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.viewModels
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

class ImportActivity : ComponentActivity() {
    private val model by viewModels<ImportModel>()
    private var sheet: Sheet? = null
    private var displayed: ImportedImage? = null
    private lateinit var picture: ImageView

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        sheet?.dismiss()
        setIntent(intent)
        model.start(intent, replace = true)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        model.start(intent)

        val root = FrameLayout(this).apply { setBackgroundColor(bg) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        val body = column().apply { pad(18, 10) }
        root.addView(body, FrameLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels, dp(560)), MATCH, Gravity.CENTER))
        val header = body.put(row())
        header.put(mark(), 30, 30)
        header.put(label("Gifomania", 20, ink, true), 0, WRAP, 1f, start = 8)
        val position = header.put(label("", 14, lime, true), WRAP)
        header.put(icon(Icon.CLOSE, "Закрыть", muted) { finish() }, 44, 44, start = 10)

        val form = column()
        val scroller = body.put(scroll(form), MATCH, 0, 1f)
        val headline = form.put(label("Сохранить в коллекцию?", 24, ink, true), top = 12)
        val stage = form.put(FrameLayout(this).apply {
            background = box(panel, 20, outline)
            clipToOutline = true
        }, MATCH, 184, 1f, top = 16)
        picture = stage.layer(ImageView(this).apply {
            contentDescription = "Предпросмотр картинки"
            scaleType = ImageView.ScaleType.FIT_CENTER
        }, margin = 1)
        val placeholder = stage.layer(column().apply { gravity = Gravity.CENTER; pad(18, 10) }, MATCH, WRAP)
        val spinner = placeholder.put(ProgressBar(this), 36, 36)
        val icon = placeholder.put(Glyph(this, Icon.IMAGE, muted, 40), 44, 44)
        val message = placeholder.put(label("", 15, muted).apply { gravity = Gravity.CENTER }, top = 12)
        val details = form.put(label("", 13, muted).apply { gravity = Gravity.CENTER }, top = 11)
        val caption = form.put(field("Название (необязательно)", max = 120).apply {
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            isSaveEnabled = false
            doAfterTextChanged { model.title = it.toString() }
        }, top = 18)
        val destination = form.put(row().apply { pad(15, 9) }, MATCH, 56, top = 10)
        val folderIcon = destination.put(Glyph(this, Icon.FOLDER, violet, 22), 24, 24)
        val folderName = destination.put(label("", 16).oneLine(), 0, WRAP, 1f, start = 11)
        val arrow = destination.put(Glyph(this, Icon.CHEVRON, muted, 19), 22, 22)
        fun showFolder(account: LibraryState) {
            val options = account.catalog?.folders.orEmpty()
            val selected = options.find { it.id == model.folder }
            if (selected == null && account.catalog != null) model.folder = null
            folderName.text = selected?.name ?: "Моя коллекция"
            folderIcon.tint = selected?.tint ?: violet
            arrow.isVisible = options.isNotEmpty()
            destination.isEnabled = options.isNotEmpty() && model.state.value.progress == null
        }
        destination.clickableBox(raised) {
            val current = library.state.value
            val dialog = Sheet(this, "Куда сохранить")
            sheet = dialog
            for (folder in listOf(null) + current.catalog?.folders.orEmpty()) {
                val active = folder?.id == model.folder
                val line = dialog.content.put(row().apply { pad(14, 0) }, MATCH, 52, top = 5)
                line.put(Glyph(this, if (folder == null) Icon.GRID else Icon.FOLDER, folder?.tint ?: violet, 21), 24, 24)
                line.put(label(folder?.name ?: "Моя коллекция", 16, if (active) lime else ink).oneLine(), 0, WRAP, 1f, 10)
                if (active) line.put(Glyph(this, Icon.CHECK, lime, 19), 22, 22)
                line.clickableBox(if (active) limeBg else raised) {
                    if (library.state.value.account === current.account) {
                        model.folder = folder?.id
                        showFolder(library.state.value)
                    }
                    dialog.dismiss()
                }
            }
            dialog.show()
        }
        val accountLabel = form.put(label("", 13, muted).oneLine(), top = 10)
        val error = form.put(label("", 14, coral), top = 10)
        val bar = body.put(ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal), MATCH, 9, top = 8)
        val buttons = body.put(row(), top = 16)
        val cancel = buttons.put(action("Отмена") { model.next() }, WRAP, 52)
        val confirm = buttons.put(action("Сохранить", Icon.CHECK, true) {
            when {
                model.state.value.image == null -> model.retry()
                library.state.value.account == null -> startActivity(Intent(this, MainActivity::class.java).setAction(CONNECT))
                else -> {
                    inputManager().hideSoftInputFromWindow(root.windowToken, 0)
                    model.save()
                }
            }
        }, 0, 52, 1f, start = 10)
        confirm.filterTouchesWhenObscured = true
        setContentView(root)

        lifecycleScope.launch {
            combine(model.state, library.state, ::Pair).collect { (state, libraryState) ->
                if (state.done) {
                    finish()
                    return@collect
                }
                val item = state.image
                val account = libraryState.account
                model.accountChanged(account)
                val saving = state.progress != null
                val available = item != null
                if (item !== displayed) {
                    stopAnimation()
                    displayed = item
                    picture.setImageDrawable(item?.drawable)
                    startAnimation()
                    scroller.scrollTo(0, 0)
                }
                if (caption.text.toString() != model.title) caption.setText(model.title)
                position.text = if (state.count > 1) "${state.index + 1} из ${state.count}" else ""
                headline.text = when {
                    available -> "Сохранить в коллекцию?"
                    state.error != null -> "Не удалось открыть"
                    else -> "Готовлю предпросмотр…"
                }
                placeholder.isVisible = !available
                spinner.isVisible = state.error == null
                icon.isVisible = state.error != null
                message.text = state.error ?: "Получаю картинку"
                details.isVisible = available
                if (item != null) details.text = item.details()
                caption.isVisible = available
                caption.isEnabled = !saving
                destination.isVisible = available && account != null
                showFolder(libraryState)
                accountLabel.isVisible = available && libraryState.ready
                accountLabel.text = if (account == null) "Подключите сервер, чтобы сохранить картинку."
                    else "${account.name}  ·  ${account.origin.removePrefix("https://")}"
                error.isVisible = available && state.error != null
                error.text = state.error
                bar.isVisible = saving
                bar.progress = state.progress ?: 0
                bar.isIndeterminate = state.progress == 100
                cancel.isVisible = !saving
                (cancel.getChildAt(0) as TextView).text = if (state.count > 1) "Пропустить" else "Отмена"
                confirm.isVisible = available || (state.error != null && model.canRetry)
                confirm.isEnabled = !saving && (!available || libraryState.ready)
                (confirm.getChildAt(0) as Glyph).symbol = if (available) Icon.CHECK else Icon.REFRESH
                (confirm.getChildAt(1) as TextView).text = when {
                    !available -> "Повторить"
                    state.progress == 100 -> "Обработка…"
                    saving -> "Сохраняю · ${state.progress}%"
                    account == null -> "Подключить сервер"
                    else -> "Сохранить"
                }
            }
        }
    }

    private fun ImportedImage.details(): String {
        val bytes = file.length()
        val size = if (bytes >= 1048576) "%.1f МБ".format(bytes / 1048576f) else "${(bytes + 1023) / 1024} КБ"
        return listOf(source, name.substringAfterLast('.').uppercase(), "$width × $height", size).joinToString("  ·  ")
    }

    private fun startAnimation() { (picture.drawable as? AnimatedImageDrawable)?.start() }
    private fun stopAnimation() { (picture.drawable as? AnimatedImageDrawable)?.stop() }

    override fun onStart() {
        super.onStart()
        startAnimation()
        library.refresh()
    }

    override fun onStop() {
        stopAnimation()
        super.onStop()
    }

    override fun onDestroy() {
        sheet?.dismiss()
        picture.setImageDrawable(null)
        super.onDestroy()
    }

    companion object {
        internal const val CONNECT = "io.github.abesmon.gifomania.CONNECT_FOR_IMPORT"
    }
}
