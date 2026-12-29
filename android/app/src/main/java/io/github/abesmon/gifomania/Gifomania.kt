package io.github.abesmon.gifomania

import android.app.Application
import android.content.Context
import android.os.SystemClock
import android.util.AtomicFile
import androidx.core.content.edit
import io.github.abesmon.gifomania.links.LinkResolver
import io.github.abesmon.gifomania.links.PublicWeb
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

data class Catalog(val items: List<Reaction>, val folders: List<Folder>) {
    companion object {
        fun parse(json: JSONObject): Catalog {
            val items = json.getJSONArray("items")
            val folders = json.getJSONArray("collections")
            return Catalog(
                List(items.length()) { Reaction.parse(items.getJSONObject(it)) }.distinctBy { it.id },
                List(folders.length()) { Folder.parse(folders.getJSONObject(it)) }
            )
        }
    }
}

data class LibraryState(
    val ready: Boolean = false,
    val account: Account? = null,
    val catalog: Catalog? = null,
    val refreshing: Boolean = false,
    val error: String? = null
)

val Context.library get() = applicationContext as Gifomania

class Gifomania : Application() {
    internal val links by lazy { LinkResolver(reader = PublicWeb(this)) }
    private val startedAt = System.currentTimeMillis()
    private val worker = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val lock = Mutex()
    private val vault by lazy { Vault(this) }
    private val preferences by lazy { getSharedPreferences("settings", MODE_PRIVATE) }
    private val live = MutableStateFlow(LibraryState())
    val state = live.asStateFlow()
    private var lastSync = 0L
    private val snapshot get() = AtomicFile(File(cacheDir, "catalog.json"))
    var media: MediaCache? = null
        private set
    var suggestions: Boolean
        get() = preferences.getBoolean("suggestions", false)
        set(value) { preferences.edit { putBoolean("suggestions", value) } }

    override fun onCreate() {
        super.onCreate()
        worker.launch {
            val account = withContext(Dispatchers.IO) {
                // A killed process may have left an unconfirmed private preview behind.
                File(cacheDir, "incoming").listFiles()?.filter { it.lastModified() < startedAt }?.forEach { it.delete() }
                vault.restore()
            }
            if (account == null) {
                withContext(Dispatchers.IO) { clearDisk() }
                live.value = LibraryState(ready = true)
                return@launch
            }
            val cached = withContext(Dispatchers.IO) {
                runCatching {
                    val saved = JSONObject(snapshot.readFully().decodeToString())
                    require(saved.getString("instance") == account.instance)
                    Catalog.parse(saved)
                }.getOrNull()
            }
            attach(account, cached)
        }
    }

    private fun attach(account: Account, cached: Catalog? = null) {
        val server = Server(account)
        media = MediaCache(this, server) { error -> expired(account, error) }
        live.value = LibraryState(true, account, cached, refreshing = false)
        refresh(force = true)
    }

    suspend fun connect(address: String, name: String, secret: String, token: Boolean) = lock.withLock {
        val account = withContext(Dispatchers.IO) {
            val authenticated = if (token) Server.withKey(address, secret) else Server.login(address, name, secret)
            vault.save(authenticated)
            authenticated
        }
        attach(account)
    }

    // Only one catalog update at a time, even when both the app and IME are visible.
    fun refresh(force: Boolean = false) {
        val current = live.value
        val account = current.account ?: return
        if (current.refreshing || (!force && lastSync > 0 && SystemClock.elapsedRealtime() - lastSync < 60_000)) return
        live.value = current.copy(refreshing = true, error = null)
        worker.launch {
            lock.withLock {
                if (live.value.account !== account) return@withLock
                try {
                    val catalog = withContext(Dispatchers.IO) {
                        val json = Server(account).fetchCatalog().put("instance", account.instance)
                        val result = Catalog.parse(json)
                        runCatching { snapshot.replace(json.toString().toByteArray()) }
                        result
                    }
                    if (live.value.account !== account) return@withLock
                    live.value = LibraryState(true, account, catalog)
                    lastSync = SystemClock.elapsedRealtime()
                    media?.trim()
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    if (live.value.account === account) {
                        live.value = live.value.copy(refreshing = false, error = error.readable())
                        expired(account, error)
                    }
                }
            }
        }
    }

    fun expired(account: Account, error: Throwable) {
        if (error is Problem && error.expired && account === live.value.account) disconnect(expired = true)
    }

    suspend fun <T> update(refreshAfter: Boolean = true, action: (Server) -> T): T {
        val account = live.value.account ?: throw Problem("Подключите сервер.")
        return try {
            val result = lock.withLock {
                if (account !== live.value.account) throw CancellationException()
                withContext(Dispatchers.IO) { action(Server(account)) }
            }
            if (account !== live.value.account) throw CancellationException()
            if (refreshAfter) refresh(force = true)
            result
        } catch (error: Exception) {
            expired(account, error)
            throw error
        }
    }

    private fun clearDisk() {
        snapshot.delete()
        File(cacheDir, "outgoing").deleteRecursively()
        File(cacheDir, "thumbs").deleteRecursively()
    }

    fun disconnect(expired: Boolean = false) {
        val account = live.value.account ?: return
        live.value = LibraryState()
        lastSync = 0
        media?.close()
        media = null
        suggestions = false
        worker.launch {
            lock.withLock {
                withContext(Dispatchers.IO) {
                    vault.clear()
                    clearDisk()
                }
            }
            live.value = LibraryState(ready = true, error = if (expired) "Сессия завершена. Войдите снова." else null)
            if (!expired) withContext(Dispatchers.IO) { runCatching { Server(account).logout() } }
        }
    }
}
