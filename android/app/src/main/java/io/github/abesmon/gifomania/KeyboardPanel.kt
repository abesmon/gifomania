package io.github.abesmon.gifomania

import android.graphics.Color
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import androidx.core.view.isVisible
import kotlinx.coroutines.CoroutineScope

class KeyboardPanel(private val ime: ReactionKeyboard) : LinearLayout(ime) {
    private var model = LibraryState()
    private var gallery: Gallery? = null
    private var suggestions = emptyList<String>()
    private var password = false
    private var supportsImages = false
    private var selection = Selection()
    private var typing = false
    private var language = 0
    private val top = put(ime.row().apply { pad(5, 0) }, MATCH, 47)
    private val logo = top.put(ime.mark(), 28, 29, start = 7)
    private val title = top.put(ime.label("Gifomania", 17, ink, true).oneLine(), 0, MATCH, 1f, 8)
    private val spinner = top.put(ProgressBar(ime), 22, 22)
    private val search = top.put(ime.icon(Icon.SEARCH, "Поиск в клавиатуре") {
        if (typing || selection.query.isNotEmpty()) {
            selection = selection.copy(query = "")
            typing = false
        } else startSearch()
        render(true)
    }, 45, 45)
    private val globe = top.put(ime.icon(Icon.GLOBE, "Предыдущая клавиатура", lime, 22) {
        ime.returnToTyping()
    }, 46, 45)
    private val hide = top.put(ime.icon(Icon.HIDE, "Скрыть клавиатуру", muted, 20) { ime.requestHideSelf(0) }, 43, 45)
    private val bar = ScopeBar(ime, true) {
        selection = if (it == Selection.CONTEXT) Selection(scope = it) else selection.copy(scope = it)
        shareItem = null
        render(true)
    }
    private val lower = ime.column().apply { gravity = Gravity.CENTER_VERTICAL }
    private val stage = FrameLayout(ime)
    private val empty = ime.column().apply { pad(14, 7); gravity = Gravity.CENTER }
    private val message = empty.put(ime.label("", 15, muted).apply { gravity = Gravity.CENTER; maxLines = 3 })
    private val button = empty.put(ime.action("Открыть Gifomania") { ime.openClient() }, WRAP, 46, top = 10)
    private val keys = ime.column().apply { pad(4, 3) }
    private val hint = ime.label("Поле принимает текст. Файл можно отправить через «Поделиться».", 12, muted)
    private val share = ime.row().apply { pad(9, 3); setBackgroundColor(panel) }
    private val shareTitle = share.put(ime.label("", 13, ink, true).oneLine(), 0, WRAP, 1f)
    private var shareItem: Reaction? = null
    private var loading = false

    init {
        orientation = VERTICAL
        setBackgroundColor(bg)
        title.gravity = Gravity.CENTER_VERTICAL
        title.clickableBox {
            if (typing || selection.query.isNotBlank()) startSearch() else ime.openClient()
        }
        logo.contentDescription = "Открыть Gifomania"
        logo.setOnClickListener { ime.openClient() }
        globe.setOnLongClickListener { ime.inputManager().showInputMethodPicker(); true }
        put(bar.view, MATCH, 41)
        put(hint.apply { pad(12, 3) })
        put(lower, MATCH, 0, 1f)
        lower.put(stage, MATCH, 0, 1f)
        stage.layer(empty)
        lower.put(keys)
        put(share)
        share.put(ime.label("Поделиться", 15, lime, true).apply {
            gravity = Gravity.CENTER
            clickableBox { shareItem?.let { ime.insert(it, shareOnly = true) } }
        }, 119, 44)
        share.put(ime.icon(Icon.CLOSE, "Закрыть", muted) { shareItem = null; render() }, 43, 44)
        reset()
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val available = resources.configuration.screenHeightDp
        val wanted = if (available < 520) (available * .58f).toInt().coerceAtLeast(186)
            else (available * .42f).toInt().coerceIn(280, 368)
        val height = resolveSize(ime.dp(wanted), heightSpec)
        super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    }

    fun reset() {
        gallery?.view?.adapter = null
        gallery?.let { stage.removeView(it.view) }
        gallery = null
        model = LibraryState()
        selection = Selection()
        suggestions = emptyList()
        shareItem = null
        typing = false
        keys.removeAllViews()
        loading = false
        password = false
        render()
    }

    fun begin(scope: CoroutineScope, protected: Boolean, acceptsImages: Boolean) {
        reset()
        password = protected
        supportsImages = acceptsImages
        if (!password) {
            val grid = Gallery(ime, scope, true, hold = { offerShare(it) }) { ime.insert(it) }
            gallery = grid
            stage.addView(grid.view, 0, FrameLayout.LayoutParams(MATCH, MATCH))
        }
        render()
    }

    fun bind(next: LibraryState, matches: List<String>?) {
        model = next
        if (!matches.isNullOrEmpty() && selection == Selection() && !typing) {
            suggestions = matches
            selection = selection.copy(scope = Selection.CONTEXT)
        }
        if (model.account == null) {
            shareItem = null
            suggestions = emptyList()
            selection = Selection()
            typing = false
        }
        render()
    }

    fun busy(value: Boolean) {
        loading = value
        spinner.isVisible = loading || model.refreshing
    }

    fun offerShare(item: Reaction) {
        shareItem = item
        typing = false
        render()
    }

    private fun render(resetScroll: Boolean = false) {
        val catalog = model.catalog
        val available = catalog != null && catalog.items.isNotEmpty() && !password
        val inSearch = typing || selection.query.isNotEmpty()
        title.text = if (inSearch) selection.query.ifEmpty { "Найти реакцию" } else "Gifomania"
        title.setTextColor(if (inSearch && selection.query.isEmpty()) muted else ink)
        title.textSize = if (inSearch) 16f else 18f
        search.isVisible = available
        search.symbol = if (inSearch) Icon.CLOSE else Icon.SEARCH
        search.contentDescription = if (inSearch) "Закрыть поиск" else "Поиск в клавиатуре"
        spinner.isVisible = loading || model.refreshing
        val wide = typing && resources.configuration.screenHeightDp < 520
        val orientation = if (wide) HORIZONTAL else VERTICAL
        if (lower.orientation != orientation) {
            lower.orientation = orientation
            stage.layoutParams = if (wide) LayoutParams(0, MATCH, 1f) else LayoutParams(MATCH, 0, 1f)
            keys.layoutParams = if (wide) LayoutParams(0, WRAP, 1.45f) else LayoutParams(MATCH, WRAP)
        }
        keys.isVisible = typing
        share.isVisible = shareItem != null
        shareTitle.text = shareItem?.title
        hint.isVisible = available && !supportsImages && !typing && shareItem == null
        bar.view.isVisible = available && !typing
        val folders = catalog?.folders.orEmpty()
        if (selection.scope !in listOf(Selection.ALL, Selection.FAVORITES, Selection.CONTEXT) &&
            folders.none { it.id == selection.scope }) selection = selection.copy(scope = Selection.ALL)
        val items = catalog?.items.orEmpty()
        val ranked = if (suggestions.isEmpty()) emptyList() else {
            val byId = items.associateBy { it.id }
            suggestions.mapNotNull { byId[it] }
        }
        if (selection.scope == Selection.CONTEXT && ranked.isEmpty()) selection = selection.copy(scope = Selection.ALL)
        bar.render(folders, selection.scope, ranked.isNotEmpty())
        val promoted = if (selection.scope == Selection.CONTEXT) ranked.take(8) else emptyList()
        val ids = promoted.mapTo(mutableSetOf()) { it.id }
        val visible = if (promoted.isEmpty()) selection.applyTo(items) else promoted + items.filterNot { it.id in ids }
        gallery?.submit(visible, resetScroll, ids)
        empty.isVisible = visible.isEmpty()
        button.isVisible = !password && model.ready && !typing && (model.account == null || !available)
        message.text = when {
            password -> "Поле пароля. Нажмите глобус, чтобы вернуться к обычной клавиатуре."
            !model.ready -> "Загрузка…"
            model.account == null -> "Подключите сервер в приложении."
            model.refreshing && catalog == null -> "Обновляю коллекцию…"
            catalog == null -> model.error ?: "Коллекция недоступна."
            items.isEmpty() -> "Загрузите реакции в Gifomania."
            else -> "Ничего не нашлось"
        }
    }

    private fun startSearch() {
        typing = true
        shareItem = null
        selection = selection.copy(scope = Selection.ALL)
        createKeys()
        render(true)
    }

    private fun createKeys() {
        keys.removeAllViews()
        val letters = when (language) {
            0 -> listOf("йцукенгшщзх", "фывапролджэ", "ячсмитьбюъ")
            1 -> listOf("qwertyuiop", "asdfghjkl", "zxcvbnm")
            else -> listOf("1234567890", "!@#%&*()-", ".,:;?+/=")
        }
        val height = if (resources.configuration.screenHeightDp < 520)
            ((resources.configuration.screenHeightDp * .58f - 66) / 4).toInt().coerceIn(27, 39) else 37
        fun key(row: LinearLayout, label: String, weight: Float = 1f, accent: Boolean = false, action: () -> Unit) =
            row.put(ime.label(label, 16, if (accent) bg else ink, true).apply {
                gravity = Gravity.CENTER
                clickableBox(if (accent) lime else raised, 7, action = action)
            }, 0, height, weight, 3)
        fun write(value: String) {
            selection = selection.copy(query = value.take(120))
            render(true)
        }
        for (lettersRow in letters) {
            val row = keys.put(ime.row(), top = 3)
            for (letter in lettersRow) key(row, letter.toString()) { write(selection.query + letter) }
        }
        val actions = keys.put(ime.row(), top = 3)
        key(actions, if (language == 0) "EN" else "РУ", 1.35f) { language = if (language == 0) 1 else 0; createKeys() }
        key(actions, if (language == 2) "ABC" else "123", 1.35f) { language = if (language == 2) 1 else 2; createKeys() }
        key(actions, "Пробел", 3.3f) { write(selection.query + " ") }
        actions.put(ime.icon(Icon.DELETE, "Стереть символ", ink) {}, 0, height, 1.6f, 3).apply {
            clickableBox(raised, 7) { write(selection.query.dropLast(1)) }
            setOnLongClickListener { write(""); true }
        }
        key(actions, "Найти", 2f, true) { typing = false; render() }
    }
}
