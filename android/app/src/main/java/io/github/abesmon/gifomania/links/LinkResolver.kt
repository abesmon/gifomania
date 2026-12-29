package io.github.abesmon.gifomania.links

import io.github.abesmon.gifomania.Problem
import kotlinx.coroutines.ensureActive
import okhttp3.HttpUrl
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import java.io.File
import java.io.IOException
import kotlin.coroutines.coroutineContext

// Handlers only describe the source. They never need credentials, Android APIs or an HTTP client.
internal interface LinkHandler {
    fun accepts(url: HttpUrl): Boolean
    fun label(url: HttpUrl): String = url.host.removePrefix("www.")
    fun candidates(url: HttpUrl): List<HttpUrl> = listOf(url)
    fun followRedirect(from: HttpUrl, to: HttpUrl): Boolean = true
    fun image(url: HttpUrl, page: Document): HttpUrl?
    fun unavailable(): String = "Не нашёл изображение. Отправьте саму картинку или прямую ссылку на неё."
}

internal sealed interface Resource {
    data class Redirect(val next: HttpUrl) : Resource
    data class Page(val html: String) : Resource
    data object Picture : Resource
    data object Unavailable : Resource
}

internal fun interface LinkReader {
    suspend fun read(url: HttpUrl, target: File): Resource
}

internal class LinkResolver(
    private val handlers: List<LinkHandler> = listOf(RedditLink),
    private val reader: LinkReader
) {
    private fun handler(url: HttpUrl) = handlers.firstOrNull { it.accepts(url) } ?: WebLink

    fun label(url: HttpUrl) = handler(url).label(url)

    // A short link can redirect to a different source. Share the request budget and
    // visited set across redirects, alternative URLs and HTML pages.
    suspend fun download(input: HttpUrl, target: File): HttpUrl {
        val visited = mutableSetOf<HttpUrl>()
        var failure: IOException? = null
        var message = handler(input).unavailable()
        suspend fun resolve(url: HttpUrl, pages: Int): HttpUrl? {
            checkLink(url)
            val source = handler(url)
            if (source !== WebLink) message = source.unavailable()
            for (candidate in source.candidates(url)) {
                coroutineContext.ensureActive()
                val request = candidate.newBuilder().fragment(null).build()
                checkLink(request)
                if (!visited.add(request)) continue
                if (visited.size > 9) throw Problem("Слишком много переходов. Отправьте прямую ссылку на картинку.")
                val result = try {
                    reader.read(request, target)
                } catch (error: IOException) {
                    if (error is Problem) throw error
                    if (failure == null) failure = error
                    continue
                }
                when (result) {
                    Resource.Picture -> return request
                    Resource.Unavailable -> continue
                    is Resource.Redirect -> {
                        if (source.followRedirect(url, result.next))
                            resolve(result.next, pages)?.let { return it }
                    }
                    is Resource.Page -> {
                        if (pages >= 2) continue
                        val next = source.image(url, Jsoup.parse(result.html, request.toString())) ?: continue
                        resolve(next, pages + 1)?.let { return it }
                    }
                }
            }
            return null
        }
        return resolve(input, 0) ?: throw Problem(failure?.let(::downloadError) ?: message)
    }
}
