package io.github.abesmon.gifomania

import android.app.Application
import android.content.Intent
import android.graphics.ImageDecoder
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileNotFoundException

internal data class ImportState(
    val index: Int = 0,
    val count: Int = 1,
    val image: ImportedImage? = null,
    val error: String? = null,
    val progress: Int? = null,
    val done: Boolean = false
)

// The file, edits and in-flight submission survive Activity recreation, never a new share.
internal class ImportModel(app: Application) : AndroidViewModel(app) {
    private val library = app.library
    private val live = MutableStateFlow(ImportState())
    val state = live.asStateFlow()
    private var items: List<Incoming>? = null
    private var loading: Job? = null
    private var owner: String? = null
    var folder: String? = null
    var title = ""

    fun start(intent: Intent, replace: Boolean = false) {
        if (items != null && !replace) return
        val received = try { receive(intent) } catch (_: RuntimeException) { emptyList() }
        if (live.value.progress != null) {
            val combined = items.orEmpty() + received
            if (received.isEmpty() || combined.size > MAX_ITEMS) {
                library.notice("Закончите текущую загрузку и поделитесь ещё раз.")
                return
            }
            items = combined
            live.value = live.value.copy(count = combined.size)
            return
        }
        loading?.cancel()
        live.value.image?.file?.delete()
        live.value = ImportState()
        title = ""
        items = received
        if (received.isEmpty() || received.size > MAX_ITEMS) {
            live.value = ImportState(error = if (received.isEmpty()) "Отправьте картинку или ссылку на неё."
                else "Можно отправить до $MAX_ITEMS картинок за раз. Выберите меньше файлов.")
            return
        }
        val suggested = intent.getStringExtra("folder")
        folder = library.state.value.catalog?.folders?.firstOrNull { it.id == suggested }?.id
        load(0)
    }

    fun accountChanged(account: Account?) {
        if (owner != null && owner != account?.instance) folder = null
        owner = account?.instance
    }

    val canRetry get() = (items?.size ?: 0) in 1..MAX_ITEMS
    fun retry() = load(live.value.index)

    private fun load(index: Int) {
        val queue = items ?: return
        val input = queue.getOrNull(index) ?: return
        loading?.cancel()
        live.value.image?.file?.delete()
        title = ""
        live.value = ImportState(index = index, count = queue.size)
        loading = viewModelScope.launch {
            var temp: File? = null
            try {
                val result = withContext(Dispatchers.IO) {
                    val dir = File(library.cacheDir, "incoming").apply { mkdirs() }
                    val target = File.createTempFile("share-", ".tmp", dir)
                    temp = target
                    library.prepareImage(input, target, library.links)
                }
                live.value = live.value.copy(image = result)
                temp = null
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                ensureActive()
                val error = when (e) {
                    is SecurityException, is FileNotFoundException -> "Нет доступа к файлу. Поделитесь им ещё раз."
                    is ImageDecoder.DecodeException -> "Телефон не смог открыть картинку. Проверьте формат файла."
                    is Problem -> e.readable()
                    else -> "Не удалось открыть картинку. Попробуйте ещё раз."
                }
                live.value = live.value.copy(error = error)
            } finally {
                temp?.delete()
            }
        }
    }

    fun next() {
        if (live.value.progress != null) return
        val index = live.value.index + 1
        if (index < live.value.count) load(index)
        else live.value = live.value.copy(done = true)
    }

    fun save() {
        val state = live.value
        val image = state.image ?: return
        val account = library.state.value.account ?: return
        if (state.progress != null || state.done || owner != account.instance) return
        val folderId = library.state.value.catalog?.folders?.firstOrNull { it.id == folder }?.id
        val caption = title.trim()
        val extension = image.name.substringAfterLast('.')
        val type = if (extension == "jpg") "image/jpeg" else "image/$extension"
        live.value = state.copy(progress = 0, error = null)
        viewModelScope.launch {
            val body = UploadBody(type, image.file.length(), { image.file.inputStream() }) { percent ->
                viewModelScope.launch {
                    if (live.value.image === image && live.value.progress != null)
                        live.value = live.value.copy(progress = percent)
                }
            }
            try {
                val fresh = library.update { it.upload(image.name, body, folderId, caption) }
                library.notice(when {
                    fresh && folderId != null -> "Сохранено в подборку"
                    fresh -> "Сохранено в коллекцию"
                    folderId != null -> "Уже в коллекции. Картинка есть в выбранной подборке."
                    else -> "Уже есть в коллекции"
                })
                live.value = live.value.copy(progress = null)
                next()
            } catch (e: Exception) {
                ensureActive()
                live.value = live.value.copy(progress = null, error = if (e is CancellationException) "Аккаунт изменился." else e.readable())
            }
        }
    }

    override fun onCleared() {
        live.value.image?.file?.delete()
    }
}
