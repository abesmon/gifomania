package io.github.abesmon.gifomania.links

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import io.github.abesmon.gifomania.BuildConfig
import io.github.abesmon.gifomania.Problem
import io.github.abesmon.gifomania.stageImage
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import kotlin.coroutines.resumeWithException

// OkHttp can skip Dns.lookup for numeric hosts. Require a domain even on redirects.
internal fun checkLink(url: HttpUrl) {
    val host = url.host.trimEnd('.')
    if (!url.isHttps || url.port != 443 || url.username.isNotEmpty() || url.password.isNotEmpty() ||
        url.toString().length > 8192 || '.' !in host || ':' in host || host.endsWith(".localhost") ||
        host.endsWith(".local") || host.substringAfterLast('.').firstOrNull() !in 'a'..'z')
        throw Problem("Нужна открытая HTTPS-ссылка без логина и пароля.")
}

internal fun downloadError(error: IOException): String = when (error) {
    is PrivateAddress -> "Ссылка ведёт в закрытую сеть. Поделитесь самим файлом."
    is UnknownHostException -> "Не удалось найти сайт. Проверьте DNS или VPN либо поделитесь самой картинкой."
    is SSLException -> "Не удалось установить защищённое соединение с сайтом. Отправьте сам файл."
    is InterruptedIOException -> "Сайт долго не отвечает. Попробуйте ещё раз."
    is ConnectException, is NoRouteToHostException -> "Сайт недоступен. Проверьте подключение или VPN."
    is SocketException -> "Соединение с сайтом прервалось. Попробуйте ещё раз."
    is FileNotFoundException -> "Не удалось создать файл предпросмотра. Проверьте свободное место."
    else -> "Не удалось загрузить картинку. Попробуйте ещё раз или отправьте файл."
}

internal fun publicRequest(url: HttpUrl): Request {
    checkLink(url)
    return Request.Builder().url(url)
        .header("User-Agent", "android:io.github.abesmon.gifomania:v${BuildConfig.VERSION_NAME} (Gifomania; +https://github.com/abesmon/gifomania)")
        // Some image CDNs redirect requests advertising text/html to their viewer.
        .header("Accept", "*/*").build()
}

// A shared URL is untrusted. Never use the authenticated Gifomania API client here.
internal class PublicWeb(context: Context) : LinkReader {
    private val network = context.getSystemService(ConnectivityManager::class.java)
    private val client = OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(40, TimeUnit.SECONDS)
        .dns(PublicDns(Dns.SYSTEM, ::freshSystemLookup) {
            network?.getNetworkCapabilities(network.activeNetwork)
                ?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
        }).build()

    override suspend fun read(url: HttpUrl, target: File): Resource {
        val request = publicRequest(url)
        return suspendCancellableCoroutine { continuation ->
            val call = client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)
                override fun onResponse(call: Call, response: Response) {
                    continuation.resumeWith(runCatching {
                        response.use { body(it, target) { continuation.isActive } }
                    })
                }
            })
        }
    }

    private fun body(response: Response, target: File, active: () -> Boolean): Resource {
        if (response.isRedirect) {
            val link = response.header("Location")?.let(response.request.url::resolve)
            return link?.let(Resource::Redirect) ?: Resource.Unavailable
        }
        if (response.code != 200) return Resource.Unavailable
        val body = response.body ?: return Resource.Unavailable
        val type = body.contentType()
        if (type?.subtype == "html" || type?.subtype == "xhtml+xml") {
            val input = body.source()
            if (body.contentLength() > PAGE_LIMIT || input.request(PAGE_LIMIT + 1)) return Resource.Unavailable
            return Resource.Page(input.readString(type.charset(Charsets.UTF_8) ?: Charsets.UTF_8))
        }
        if (!active() || !stageImage(body.byteStream(), body.contentLength(), target, active)) return Resource.Unavailable
        return Resource.Picture
    }

    private companion object {
        const val PAGE_LIMIT = 1536L * 1024
    }
}
