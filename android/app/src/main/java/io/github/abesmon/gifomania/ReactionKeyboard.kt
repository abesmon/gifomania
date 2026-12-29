package io.github.abesmon.gifomania

import android.content.ClipDescription
import android.content.Intent
import android.inputmethodservice.InputMethodService
import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputContentInfo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

internal object InputPolicy {
    fun password(type: Int): Boolean {
        val variation = type and InputType.TYPE_MASK_VARIATION
        return when (type and InputType.TYPE_MASK_CLASS) {
            InputType.TYPE_CLASS_TEXT -> variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
            InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
            else -> false
        }
    }

    fun suggestions(enabled: Boolean, type: Int, flags: Int): Boolean {
        if (!enabled || (flags and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING) != 0) return false
        if (type and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT || password(type)) return false
        return when (type and InputType.TYPE_MASK_VARIATION) {
            InputType.TYPE_TEXT_VARIATION_NORMAL, InputType.TYPE_TEXT_VARIATION_SHORT_MESSAGE,
            InputType.TYPE_TEXT_VARIATION_LONG_MESSAGE, InputType.TYPE_TEXT_VARIATION_WEB_EDIT_TEXT -> true
            else -> false
        }
    }
}

class ReactionKeyboard : InputMethodService() {
    private var panel: KeyboardPanel? = null
    private var lifecycle: CoroutineScope? = null
    private var sending: Job? = null
    private var editor = 0L

    override fun onEvaluateFullscreenMode() = false

    override fun onCreateInputView(): View {
        val view = KeyboardPanel(this)
        panel = view
        return view
    }

    override fun onStartInput(attribute: EditorInfo?, restarting: Boolean) {
        super.onStartInput(attribute, restarting)
        finishPanel()
    }

    override fun onStartInputView(info: EditorInfo, restarting: Boolean) {
        super.onStartInputView(info, restarting)
        val view = panel ?: return
        lifecycle?.cancel()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        lifecycle = scope
        val ticket = editor
        val connection = currentInputConnection
        val password = InputPolicy.password(info.inputType)
        val supportsImages = info.contentMimeTypes.orEmpty().any { it.startsWith("image/") || it == "*/*" }
        view.begin(scope, password, supportsImages)
        if (password) return
        library.refresh()
        var checked = false
        scope.launch {
            library.state.collect { state ->
                var suggested: List<String>? = null
                val catalog = state.catalog
                if (!checked && catalog != null) {
                    checked = true
                    if (ticket == editor && currentInputEditorInfo === info && currentInputConnection === connection &&
                        InputPolicy.suggestions(library.suggestions, info.inputType, info.imeOptions)
                    ) {
                        // Never keep surrounding text in a field, an editor bundle or a network request.
                        val draft = runCatching { connection?.getTextBeforeCursor(96, 0) }.getOrNull()
                        if (!draft.isNullOrEmpty()) suggested = Suggestions.rank(catalog.items, draft).map { it.id }
                    }
                }
                view.bind(state, suggested)
            }
        }
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        finishPanel()
        super.onFinishInputView(finishingInput)
    }

    override fun onFinishInput() {
        finishPanel()
        super.onFinishInput()
    }

    private fun finishPanel() {
        editor++
        lifecycle?.cancel()
        lifecycle = null
        sending = null
        panel?.reset()
    }

    override fun onDestroy() {
        finishPanel()
        panel = null
        super.onDestroy()
    }

    fun returnToTyping() {
        if (!switchToPreviousInputMethod()) inputManager().showInputMethodPicker()
    }

    fun openClient() {
        startActivity(Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }

    fun insert(item: Reaction, shareOnly: Boolean = false) {
        val scope = lifecycle ?: return
        if (sending?.isActive == true) return
        val media = library.media ?: return
        val info = currentInputEditorInfo ?: return
        if (InputPolicy.password(info.inputType)) return
        val connection = currentInputConnection ?: return
        val ticket = editor
        val supported = info.contentMimeTypes.orEmpty().any { ClipDescription.compareMimeTypes(item.mime, it) }
        if (!shareOnly && !supported) {
            panel?.offerShare(item)
            return
        }
        sending = scope.launch {
            panel?.busy(true)
            try {
                val file = media.prepare(item)
                // A download may outlive the chat it was started from. Never
                // deliver a selection into the next editor or another account.
                if (ticket != editor || !isInputViewShown || media !== library.media ||
                    currentInputConnection !== connection || currentInputEditorInfo?.packageName != info.packageName
                ) return@launch
                if (shareOnly) {
                    file.share(this@ReactionKeyboard)
                } else {
                    val data = InputContentInfo(file.uri, file.description, null)
                    val accepted = runCatching {
                        connection.commitContent(data, InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION, null)
                    }.getOrDefault(false)
                    if (!accepted) panel?.offerShare(item)
                }
            } catch (error: Exception) {
                if (error !is CancellationException) notice(error.readable())
            } finally {
                if (ticket == editor) panel?.busy(false)
            }
        }
    }
}
