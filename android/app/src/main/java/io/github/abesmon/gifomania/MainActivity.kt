package io.github.abesmon.gifomania

import android.content.Intent
import android.graphics.Color
import android.widget.TextView
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.Switch
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private var screen: View? = null
    private var owner: Account? = null
    private var home: Home? = null
    private var sheet: Sheet? = null
    private var selectFolder: String? = null
    private var previous: Bundle? = null
    private val picker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty() && owner != null) sendFiles(uris, selectFolder)
        selectFolder = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        previous = savedInstanceState
        selectFolder = savedInstanceState?.getString("uploadTarget")
        root = FrameLayout(this).apply { setBackgroundColor(bg) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        setContentView(root)
        root.layer(ProgressBar(this), 42, 42)
        lifecycleScope.launch {
            library.state.collect { state ->
                if (intent.action == ImportActivity.CONNECT && state.account != null) {
                    finish()
                    return@collect
                }
                if (owner !== state.account || screen == null || !state.ready) {
                    sheet?.dismiss()
                    home?.close()
                    home = null
                    root.removeAllViews()
                    owner = state.account
                    screen = when {
                        !state.ready -> null
                        state.account == null -> loginScreen(state.error)
                        else -> Home(state.account, previous?.takeIf { it.getString("owner") == state.account.instance })
                            .also { home = it; previous = null }.body
                    }
                    val current = screen
                    if (current == null) root.layer(ProgressBar(this@MainActivity), 42, 42)
                    else root.layer(current)
                }
                home?.render(state)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        library.refresh()
        home?.updateKeyboard()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("uploadTarget", selectFolder)
        home?.save(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        sheet?.dismiss()
        home?.close()
        super.onDestroy()
    }

    fun openSheet(title: String) = Sheet(this, title).also {
        sheet?.dismiss()
        sheet = it
    }

    private fun loginScreen(message: String?): View {
        val form = column()
        form.pad(24, 24)
        val brand = form.put(row())
        brand.put(mark(), 38, 38)
        brand.put(label("Gifomania", 25, ink, true), WRAP, start = 10)
        form.put(label("Ваша коллекция\nв клавиатуре", 32, ink, true), top = 30)
        form.put(label("Подключите свой сервер Gifomania.", 16, muted), top = 10)
        form.put(label("Адрес сервера", 14, ink, true), top = 26)
        val host = form.put(field("https://gif.example.org", InputType.TYPE_CLASS_TEXT or
            InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS, 512), top = 8)
        val usernameLabel = form.put(label("Логин", 14, ink, true), top = 17)
        val username = form.put(field("Ваш логин", InputType.TYPE_CLASS_TEXT or
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS, 40), top = 8)
        username.setAutofillHints(View.AUTOFILL_HINT_USERNAME)
        val secretLabel = form.put(label("Пароль", 14, ink, true), top = 17)
        val frame = form.put(FrameLayout(this), top = 8)
        val password = frame.layer(field("Ваш пароль", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD).apply {
            setPaddingRelative(dp(16), dp(11), dp(54), dp(11))
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            setAutofillHints(View.AUTOFILL_HINT_PASSWORD)
            isSaveEnabled = false
        }, MATCH, WRAP)
        val reveal = frame.layer(Glyph(this, Icon.EYE, muted, 21), 48, 48, Gravity.END or Gravity.CENTER_VERTICAL)
        fun obscure(hidden: Boolean) {
            password.transformationMethod = if (hidden) android.text.method.PasswordTransformationMethod.getInstance() else null
            reveal.tint = if (hidden) muted else lime
            reveal.contentDescription = if (hidden) "Показать" else "Скрыть"
            password.setSelection(password.text.length)
        }
        obscure(true)
        reveal.clickableBox { obscure(password.transformationMethod == null) }
        var token = false
        val explanation = form.put(label("Создайте ключ на сайте Gifomania в разделе API.", 13, muted), top = 9)
        explanation.isVisible = false
        val error = form.put(label(message.orEmpty(), 14, coral), top = 12)
        error.isVisible = message != null
        var busy = false
        val connect = form.put(action("Подключиться", Icon.CHECK, true) {}, top = 24)
        val mode = form.put(label("Войти по API-ключу", 15, lime, true), MATCH, 52, top = 3)
        mode.gravity = Gravity.CENTER
        mode.clickableBox {
            if (!busy) {
                token = !token
                usernameLabel.isVisible = !token
                username.isVisible = !token
                secretLabel.text = if (token) "API-ключ" else "Пароль"
                password.hint = if (token) "gm_…" else "Ваш пароль"
                password.text.clear()
                obscure(true)
                explanation.isVisible = token
                error.isVisible = false
                mode.text = if (token) "Войти с паролем" else "Войти по API-ключу"
            }
        }
        connect.setOnClickListener {
            if (busy) return@setOnClickListener
            val address = host.text.toString()
            val login = username.text.toString()
            val secret = password.text.toString()
            if (address.isBlank() || (!token && login.isBlank()) || secret.isEmpty()) {
                error.text = "Заполните все поля."
                error.isVisible = true
                return@setOnClickListener
            }
            inputManager().hideSoftInputFromWindow(password.windowToken, 0)
            obscure(true)
            busy = true
            error.isVisible = false
            val caption = connect.getChildAt(1) as TextView
            caption.text = "Подключаюсь…"
            connect.alpha = .6f
            lifecycleScope.launch {
                try {
                    library.connect(address, login, secret, token)
                    password.text.clear()
                    inputManager().hideSoftInputFromWindow(root.windowToken, 0)
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    error.text = e.readable()
                    error.isVisible = true
                } finally {
                    busy = false
                    caption.text = "Подключиться"
                    connect.alpha = 1f
                }
            }
        }
        password.setOnEditorActionListener { _, _, _ -> connect.performClick() }
        val wrap = FrameLayout(this)
        wrap.addView(form, FrameLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels, dp(480)), WRAP, Gravity.CENTER))
        return scroll(wrap)
    }

    private fun keyboardEnabled() = inputManager().enabledInputMethodList.any { it.packageName == packageName }

    private fun keyboardSheet() {
        val dialog = openSheet("Клавиатура")
        with(dialog.content) {
            put(label("Включите Gifomania в настройках Android. В чате откройте список клавиатур и выберите Gifomania.", 15, muted))
            put(action("Настройки клавиатур", Icon.KEYBOARD, primary = !keyboardEnabled()) {
                dialog.dismiss()
                startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS))
            }, top = 18)
            put(action("Выбрать клавиатуру", Icon.GLOBE, primary = keyboardEnabled()) {
                dialog.dismiss()
                inputManager().showInputMethodPicker()
            }, top = 10)
            put(label("Чтобы вернуться к обычной клавиатуре, нажмите глобус. Удерживайте его, чтобы открыть список.", 14, muted), top = 12)
            val suggestions = put(Switch(this@MainActivity).apply {
                text = "Подсказки по тексту"
                textSize = 17f
                setTextColor(ink)
                isChecked = library.suggestions
                setOnCheckedChangeListener { _, enabled -> library.suggestions = enabled }
            }, MATCH, 52, top = 13)
            suggestions.isSaveEnabled = false
            put(label("При открытии клавиатуры подбор идёт на телефоне по последним 96 символам перед курсором. Текст не сохраняется и не отправляется на сервер. В полях паролей и приватном режиме подсказки отключены.", 14, muted), top = 4)
        }
        dialog.show()
    }

    private fun accountSheet(account: Account) {
        val dialog = openSheet("Аккаунт")
        with(dialog.content) {
            val user = put(row())
            user.put(avatar(account.name), 49, 49)
            val info = user.put(column(), 0, WRAP, 1f, 14)
            info.put(label(account.name, 19, ink, true).oneLine())
            info.put(label(account.origin, 14, muted), top = 3)
            put(action("Настроить клавиатуру", Icon.KEYBOARD) { keyboardSheet() }, top = 24)
            put(action("Обновить коллекцию", Icon.REFRESH) {
                library.refresh(force = true)
                dialog.dismiss()
            }, top = 10)
            put(label("Зажмите карточку и перетащите её в соседнее окно. Нажмите на карточку, чтобы посмотреть анимацию или поделиться файлом.", 14, muted), top = 18)
            put(label(if (account.byKey) "При выходе ключ удалится с телефона. Отозвать его можно на сайте в разделе API."
                else "При выходе с телефона удалятся сессия и кеш коллекции.", 14, muted), top = 18)
            val logout = put(label("Выйти из аккаунта", 15, coral, true), MATCH, 50, top = 12)
            logout.gravity = Gravity.CENTER
            logout.clickableBox(0x19ff8092) {
                dialog.dismiss()
                library.disconnect()
            }
        }
        dialog.show()
    }

    private fun avatar(username: String) = label(username.take(1).uppercase(), 17, bg, true).apply {
        gravity = Gravity.CENTER
        background = box(violet, 32)
    }

    private inner class Home(private val account: Account, saved: Bundle?) {
        val body = column()
        private val heading = body.put(row().apply { pad(16, 5) })
        private val keyboard: Glyph
        private val searchBox: LinearLayout
        private val filterButton: Glyph
        private var selection = Selection(saved?.getString("scope") ?: Selection.ALL,
            saved?.getString("kind").orEmpty(), saved?.getString("query").orEmpty())
        private var initialPosition = saved?.getInt("first") ?: 0
        private val bar = ScopeBar(this@MainActivity, false) { change(selection.copy(scope = it)) }
        private val title = label("Моя коллекция", 23, ink, true).oneLine()
        private val count = label("", 13, muted, true).apply { pad(8, 4); background = box(raised, 8) }
        private val stateText = label("", 14, muted).apply { pad(16, 8) }
        private val gallery = Gallery(this@MainActivity, lifecycleScope, false) { preview(it) }
        private val empty = column().apply { gravity = Gravity.CENTER; pad(20) }
        private val emptyTitle = label("", 19, ink, true).apply { gravity = Gravity.CENTER }
        private val emptyHint = label("", 14, muted).apply { gravity = Gravity.CENTER }
        private val progress = ProgressBar(this@MainActivity)
        private val typeLabels = linkedMapOf("" to "Все форматы", "gif" to "Гифки", "meme" to "Мемы",
            "image" to "Картинки", "sticker" to "Стикеры")
        private var data: LibraryState? = null

        init {
            heading.put(mark(), 31, 31)
            heading.put(label("Gifomania", 21, ink, true).oneLine(), 0, WRAP, 1f, 8)
            keyboard = heading.put(icon(Icon.KEYBOARD, "Клавиатура Gifomania", lime, 23) { keyboardSheet() }, 46, 46)
            val profile = heading.put(avatar(account.name), 36, 36, start = 5)
            profile.contentDescription = "Настройки аккаунта"
            profile.clickableBox(violet, 30) { accountSheet(account) }
            updateKeyboard()

            val tools = body.put(row().apply { pad(16, 4) })
            searchBox = tools.put(row().apply { background = box(panel, 15, outline) }, 0, 48, 1f)
            searchBox.put(Glyph(this@MainActivity, Icon.SEARCH, muted, 20), 20, 28, start = 13)
            val input = searchBox.put(field("Поиск по коллекции", max = 200).apply {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                imeOptions = EditorInfo.IME_ACTION_SEARCH or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                setBackgroundColor(Color.TRANSPARENT)
                pad(9, 0)
                textSize = 15f
                setOnEditorActionListener { view, _, _ ->
                    inputManager().hideSoftInputFromWindow(view.windowToken, 0)
                    view.clearFocus()
                    true
                }
            }, 0, MATCH, 1f)
            val clear = searchBox.put(icon(Icon.CLOSE, "Очистить поиск", muted) { input.text.clear() }, 40, 44)
            clear.isVisible = false
            filterButton = searchBox.put(icon(Icon.FILTER, "Выбрать формат", muted) { types() }, 44, 46)
            input.doAfterTextChanged {
                clear.isVisible = !it.isNullOrEmpty()
                filterButton.isVisible = !clear.isVisible
                change(selection.copy(query = it.toString()))
            }
            if (selection.query.isNotEmpty()) input.setText(selection.query)
            tools.put(icon(Icon.UPLOAD, "Загрузить файлы", bg, 22) {}, 48, 48, start = 10).apply {
                clickableBox(lime, 15) { upload() }
            }
            body.put(bar.view, MATCH, 44, top = 7)
            val row = body.put(row().apply { pad(16, 6) }, top = 4)
            row.put(title, WRAP, WRAP)
            row.put(count, WRAP, WRAP, start = 9)
            row.put(View(this@MainActivity), 0, 1, 1f)
            row.put(icon(Icon.REFRESH, "Обновить коллекцию", muted, 19) { library.refresh(true) }, 40, 40)
            row.addOnLayoutChangeListener { _, l, _, r, _, _, _, _, _ ->
                val limit = (r - l - dp(144)).coerceAtLeast(dp(70))
                if (title.maxWidth != limit) title.maxWidth = limit
            }
            body.put(stateText)
            val stage = body.put(FrameLayout(this@MainActivity), MATCH, 0, 1f)
            stage.layer(gallery.view)
            stage.layer(empty)
            empty.put(mark(), 56, 56)
            empty.put(emptyTitle, top = 16)
            empty.put(emptyHint, top = 8)
            stage.layer(progress, 42, 42)
            stateText.clickableBox { library.refresh(force = true) }
        }

        fun save(out: Bundle) {
            out.putString("owner", account.instance)
            out.putString("scope", selection.scope)
            out.putString("kind", selection.kind)
            out.putString("query", selection.query)
            out.putInt("first", gallery.firstVisible())
        }

        fun close() {
            gallery.view.adapter = null
        }

        fun updateKeyboard() {
            keyboard.tint = if (keyboardEnabled()) ink else lime
        }

        private fun change(next: Selection) {
            selection = next
            data?.let { render(it, true) }
        }

        private fun upload() {
            val folder = data?.catalog?.folders?.firstOrNull { it.id == selection.scope }
            val dialog = openSheet("Добавить в коллекцию")
            with(dialog.content) {
                put(action("Выбрать файлы", Icon.UPLOAD, true) {
                    dialog.dismiss()
                    selectFolder = folder?.id
                    picker.launch(arrayOf("image/*", "video/mp4", "video/webm", "application/x-tgsticker", "application/gzip"))
                })
                put(label("Или по ссылке", 15, ink, true), top = 22)
                val address = put(field("Ссылка на картинку или страницу",
                    InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS,
                    8192), top = 10)
                val preview = put(action("Предпросмотр", Icon.GLOBE) {
                    val text = address.text.toString()
                    if (sharedLinks(text).isEmpty()) {
                        address.error = "Вставьте ссылку с https://"
                    } else {
                        dialog.dismiss()
                        startActivity(Intent(this@MainActivity, ImportActivity::class.java).apply {
                            action = Intent.ACTION_SEND
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, text)
                            putExtra("folder", folder?.id)
                        })
                    }
                }, top = 10)
                address.imeOptions = EditorInfo.IME_ACTION_GO
                address.setOnEditorActionListener { _, _, _ -> preview.performClick() }
                put(label("Из другого приложения выберите «Поделиться» → Gifomania.", 14, muted), top = 14)
            }
            dialog.show()
        }

        private fun types() {
            val dialog = openSheet("Формат")
            typeLabels.forEach { (key, name) ->
                val active = key == selection.kind
                val line = dialog.content.put(row(), MATCH, 49, top = 4)
                line.pad(14, 0)
                line.put(label(name, 16, if (active) lime else ink, active), 0, WRAP, 1f)
                if (active) line.put(Glyph(this@MainActivity, Icon.CHECK, lime, 20), 24, 24)
                line.clickableBox(if (active) limeBg else panel) {
                    change(selection.copy(kind = key))
                    dialog.dismiss()
                }
            }
            dialog.show()
        }

        fun render(state: LibraryState, reset: Boolean = false) {
            data = state
            val catalog = state.catalog
            val folders = catalog?.folders.orEmpty()
            val folder = folders.firstOrNull { it.id == selection.scope }
            if (catalog != null && folder == null && selection.scope != Selection.FAVORITES) selection = selection.copy(scope = Selection.ALL)
            bar.render(folders, selection.scope)
            val visible = selection.applyTo(catalog?.items.orEmpty())
            gallery.submit(visible, reset)
            if (initialPosition > 0 && visible.isNotEmpty()) {
                gallery.view.scrollToPosition(initialPosition.coerceAtMost(visible.lastIndex))
                initialPosition = 0
            }
            filterButton.tint = if (selection.kind.isEmpty()) muted else lime
            title.text = when {
                selection.kind.isNotEmpty() -> typeLabels[selection.kind]
                selection.query.isNotBlank() -> "Результаты"
                selection.scope == Selection.FAVORITES -> "Избранное"
                else -> folder?.name ?: "Моя коллекция"
            }
            count.text = java.text.NumberFormat.getIntegerInstance().format(visible.size)
            count.isVisible = catalog != null
            stateText.text = when {
                state.error != null -> state.error + " Нажмите, чтобы повторить."
                state.refreshing && catalog != null -> "Обновляю коллекцию…"
                else -> ""
            }
            stateText.setTextColor(if (state.error != null) coral else muted)
            stateText.isVisible = stateText.text.isNotEmpty()
            progress.isVisible = state.refreshing && catalog == null
            empty.isVisible = visible.isEmpty() && !progress.isVisible
            emptyTitle.text = when {
                catalog == null -> "Коллекция недоступна"
                catalog.items.isEmpty() -> "Пока нет реакций"
                else -> "Ничего не нашлось"
            }
            emptyHint.text = when {
                catalog == null -> "Проверьте подключение и обновите коллекцию."
                catalog.items.isEmpty() -> "Загрузите любимые гифки, мемы или стикеры кнопкой со стрелкой."
                selection.scope == Selection.FAVORITES -> "Нажмите на сердечко в открытой карточке."
                else -> "Измените запрос или выберите другую подборку."
            }
        }
    }
}
