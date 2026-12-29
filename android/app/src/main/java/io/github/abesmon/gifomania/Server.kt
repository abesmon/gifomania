package io.github.abesmon.gifomania

import kotlinx.coroutines.ensureActive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import kotlin.coroutines.coroutineContext

class Problem(message: String, val expired: Boolean = false) : IOException(message)

fun Throwable.readable(): String = when (this) {
    is Problem -> message.orEmpty()
    is SSLException -> "Не удалось проверить сертификат сервера."
    is SocketTimeoutException -> "Сервер долго не отвечает. Попробуйте ещё раз."
    is JSONException, is IllegalArgumentException -> "Проверьте адрес и версию сервера Gifomania."
    is IOException -> "Нет связи с сервером. Проверьте адрес и интернет."
    else -> "Не удалось выполнить действие. Попробуйте ещё раз."
}

fun serverOrigin(input: String): String {
    val address = input.trim()
    val url = (if ("://" in address) address else "https://$address").toHttpUrlOrNull()
        ?: throw Problem("Укажите адрес сервера, например gif.example.org")
    if (url.encodedPath != "/" || url.query != null || url.fragment != null ||
        url.username.isNotEmpty() || url.password.isNotEmpty() || '\\' in address
    ) throw Problem("Укажите только адрес сервера без пути, логина и параметров.")
    if (!url.isHttps && (!BuildConfig.DEBUG || url.host !in setOf("127.0.0.1", "localhost", "10.0.2.2")))
        throw Problem("Для подключения нужен HTTPS.")
    return url.toString().removeSuffix("/")
}

// Deliberately not a data class. Credentials must not appear in toString().
class Account(val origin: String, val name: String, val secret: String, val instance: String = UUID.randomUUID().toString()) {
    val byKey get() = secret.startsWith("gm_") && '=' !in secret

    fun serialize() = JSONObject().put("server", origin).put("name", name)
        .put("secret", secret).put("instance", instance).toString()

    companion object {
        fun parse(value: String): Account {
            val data = JSONObject(value)
            return Account(
                serverOrigin(data.getString("server")), data.getString("name"),
                data.getString("secret"), UUID.fromString(data.getString("instance")).toString()
            )
        }
    }
}

private val jsonType = "application/json; charset=utf-8".toMediaType()
private fun JSONObject.body() = toString().toRequestBody(jsonType)
private val apiClient = OkHttpClient.Builder()
    .followRedirects(false).followSslRedirects(false)
    .connectTimeout(12, TimeUnit.SECONDS).readTimeout(25, TimeUnit.SECONDS)
    .callTimeout(50, TimeUnit.SECONDS).build()
private val uploadClient = apiClient.newBuilder()
    .callTimeout(5, TimeUnit.MINUTES).readTimeout(3, TimeUnit.MINUTES).build()

class Server(val account: Account) {
    private fun request(path: String): Request.Builder {
        require(path.startsWith("/api/v1/"))
        val builder = Request.Builder().url(account.origin + path)
        return if (account.byKey) builder.header("Authorization", "Bearer ${account.secret}")
        else builder.header("Cookie", account.secret)
    }

    fun logout() {
        if (!account.byKey)
            execute(request("/api/v1/auth/logout").post(ByteArray(0).toRequestBody()).build()) { Unit }
    }

    private fun get(path: String) = execute(request("/api/v1/$path").get().build()) { it.json() }

    suspend fun fetchCatalog(): JSONObject {
        val library = get("library")
        val items = JSONArray()
        var offset = 0
        do {
            coroutineContext.ensureActive()
            val page = get("gifs?limit=100&offset=$offset")
            val batch = page.getJSONArray("items")
            require(page.getInt("offset") == offset && batch.length() <= 100)
            for (i in 0 until batch.length()) items.put(batch.getJSONObject(i))
            offset += batch.length()
        } while (batch.length() > 0 && offset < page.getInt("total"))
        return JSONObject().put("items", items)
            .put("collections", library.optJSONArray("collections") ?: JSONArray())
    }

    fun edit(item: Reaction, changes: JSONObject): Reaction {
        val call = request("/api/v1/gifs/${item.id}").patch(changes.body())
        return execute(call.build()) { Reaction.parse(it.json()) }
    }

    fun membership(itemId: String, folderId: String, add: Boolean) {
        val change = JSONObject().put(if (add) "add" else "remove", JSONArray().put(itemId))
        execute(request("/api/v1/collections/$folderId/items").patch(change.body()).build()) { Unit }
    }

    fun upload(filename: String, file: RequestBody, folderId: String?, title: String? = null): Boolean {
        val data = MultipartBody.Builder().setType(MultipartBody.FORM)
        val metadata = JSONObject()
        if (folderId != null) metadata.put("collectionIds", JSONArray().put(folderId))
        if (!title.isNullOrBlank()) metadata.put("title", title.trim())
        if (metadata.length() > 0) data.addFormDataPart("metadata", metadata.toString())
        data.addFormDataPart("file", filename, file)
        val upload = request("/api/v1/gifs").post(data.build()).build()
        uploadClient.newCall(upload).execute().use { response ->
            if (response.code == 409) {
                val duplicate = response.json()
                if (duplicate.optString("code") != "duplicate") throw Problem("Не удалось загрузить файл.")
                val item = Reaction.parse(duplicate.getJSONObject("existing"))
                if (folderId != null && folderId !in item.folders) {
                    membership(item.id, folderId, true)
                }
                return false
            }
            response.checkSuccess()
            return true
        }
    }

    fun download(item: Reaction, preview: Boolean, target: File) {
        val path = if (preview) item.preview else item.original
        execute(request(path).get().build()) { response ->
            val body = response.body ?: throw IOException()
            val expected = if (preview) "image/webp" else item.mime
            if (body.contentType()?.toString()?.substringBefore(';') != expected)
                throw Problem("Сервер вернул неподдерживаемый формат.")
            val limit = if (preview) 4L * 1024 * 1024 else item.size
            var received = 0L
            body.byteStream().use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(32 * 1024)
                    while (true) {
                        val length = input.read(buffer)
                        if (length == -1) break
                        received += length
                        if (received > limit) throw Problem("Файл превышает ожидаемый размер.")
                        output.write(buffer, 0, length)
                    }
                }
            }
            if (received == 0L || (!preview && received != item.size))
                throw Problem("Файл загружен не полностью.")
        }
    }

    companion object {
        fun login(address: String, username: String, password: String): Account {
            val origin = serverOrigin(address)
            val body = JSONObject().put("username", username.trim()).put("password", password).body()
            val request = Request.Builder().url("$origin/api/v1/auth/login").post(body).build()
            return execute(request) { response ->
                val cookie = response.headers("Set-Cookie").map { it.substringBefore(';') }
                    .firstOrNull { it.matches(Regex("gifomania_session=[a-zA-Z0-9_-]+")) }
                    ?: throw Problem("Сервер не вернул сессию Gifomania.")
                Account(origin, response.json().getJSONObject("user").getString("username"), cookie)
            }
        }

        fun withKey(address: String, key: String): Account {
            val origin = serverOrigin(address)
            val token = key.trim()
            if (!token.matches(Regex("gm_[a-zA-Z0-9_-]+"))) throw Problem("Проверьте API-ключ Gifomania.")
            val session = Server(Account(origin, "", token)).get("session")
            val user = session.optJSONObject("user") ?: throw Problem("API-ключ не подошёл.")
            return Account(origin, user.getString("username"), token)
        }

        private fun Response.json(): JSONObject {
            val stream = body?.source() ?: throw IOException()
            if (stream.request(8L * 1024 * 1024)) throw Problem("Слишком большой ответ сервера.")
            return JSONObject(stream.readUtf8())
        }

        private fun Response.checkSuccess() {
            if (isSuccessful) return
            throw when (code) {
                401 -> if (request.url.encodedPath.endsWith("/auth/login")) Problem("Проверьте логин и пароль.")
                    else Problem("Войдите снова или проверьте API-ключ.", expired = true)
                403 -> Problem("Сервер отклонил запрос.")
                404 -> Problem("Сервер или файл не найден.")
                413 -> Problem("Файл слишком большой.")
                422 -> Problem("Сервер не смог обработать этот файл.")
                429 -> Problem("Слишком много запросов. Попробуйте через минуту.")
                in 300..399 -> Problem("Укажите конечный HTTPS-адрес сервера без перенаправления.")
                else -> Problem("Ошибка сервера ($code). Попробуйте ещё раз.")
            }
        }

        private fun <T> execute(request: Request, read: (Response) -> T): T =
            apiClient.newCall(request).execute().use { it.checkSuccess(); read(it) }
    }
}
