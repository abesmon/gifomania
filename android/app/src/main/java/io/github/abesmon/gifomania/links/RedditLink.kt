package io.github.abesmon.gifomania.links

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

internal object RedditLink : LinkHandler {
    private val sites = setOf("reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com",
        "m.reddit.com", "sh.reddit.com", "embed.reddit.com", "redd.it")
    private val previews = setOf("preview.redd.it", "cf.preview.redd.it", "external-preview.redd.it")
    private val media = previews + "i.redd.it"
    private val file = Regex("""(?:.*-v\d+-)?([a-z0-9]{6,32}\.(?:png|jpe?g|gif|webp|avif))""", RegexOption.IGNORE_CASE)
    private val id = Regex("[a-z0-9]{3,32}", RegexOption.IGNORE_CASE)

    override fun accepts(url: HttpUrl) = url.host in sites || url.host in media
    override fun label(url: HttpUrl) = if (url.host in previews) "Превью Reddit" else "Reddit"

    private fun comment(url: HttpUrl): String? {
        val parts = url.pathSegments
        val index = parts.indexOf("comments")
        if (index < 0) return null
        // /comments/<post>/comment/<id>/ and /comments/<post>/<slug>/<id>/
        return (parts.getOrNull(index + 3)?.takeIf { it.isNotBlank() }
            ?: url.queryParameter("comment") ?: url.queryParameter("comment_id")
            ?: url.fragment?.takeIf { it.startsWith("t1_") })
            ?.removePrefix("t1_")?.takeIf(id::matches)
    }

    override fun followRedirect(from: HttpUrl, to: HttpUrl): Boolean {
        val target = comment(from) ?: return true
        // A login wall or removed comment can redirect to the post itself.
        return to.host in sites && comment(to) == target
    }

    override fun candidates(url: HttpUrl): List<HttpUrl> {
        if (url.host in previews && url.host != "external-preview.redd.it") {
            // Android shares a bare filename, the web client prefixes it with a title and "-v0-".
            val name = file.matchEntire(url.pathSegments.last())?.groupValues?.get(1)
            if (name != null) {
                val original = HttpUrl.Builder().scheme("https").host("i.redd.it").addPathSegment(name).build()
                // Reddit signs the query *before* the share sheet adds its tracking parameters.
                val signed = url.newBuilder().apply {
                    url.queryParameterNames.filter { it.startsWith("utm_", ignoreCase = true) }
                        .forEach { removeAllQueryParameters(it) }
                }.build()
                val mirror = signed.newBuilder().host("preview.redd.it").build()
                return listOf(original, signed, mirror).distinct()
            }
        }
        if (url.host in sites && url.encodedPath.trimEnd('/') == "/media") {
            val direct = url.queryParameter("url")?.toHttpUrlOrNull()
            if (direct != null && direct.host in media) return candidates(direct)
        }
        if (url.host in sites && "comments" in url.pathSegments) {
            val embed = url.newBuilder().host("embed.reddit.com").query(null).fragment(null)
            comment(url)?.let { target ->
                val index = url.pathSegments.indexOf("comments")
                val post = url.pathSegments.getOrNull(index + 1) ?: return@let
                if (!id.matches(post)) return@let
                embed.encodedPath(url.encodedPath.substringBefore("/comments/") + "/comments/$post/comment/$target/")
            }
            return listOf(embed.build(), url).distinct()
        }
        return listOf(url)
    }

    private fun mediaIn(root: Element, base: HttpUrl): HttpUrl? {
        for (node in root.select("a[href], img[src]")) {
            val path = node.attr(if (node.normalName() == "img") "src" else "href")
            val link = base.resolve(path) ?: continue
            if (link.host in media && link.isHttps) return link
        }
        return null
    }

    override fun image(url: HttpUrl, page: Document): HttpUrl? {
        val target = comment(url)
        if (target != null) {
            // Never use the post cover, another reply, an avatar or a community icon for a comment.
            val body = page.getElementById("t1_$target-post-rtjson-content")
                ?: page.getElementById("t1_$target-comment-rtjson-content")
                ?: page.selectFirst("shreddit-comment[thingid=t1_$target] > [slot=comment]")
                ?: return null
            return mediaIn(body, url)
        }
        if ("s" in url.pathSegments || url.host == "redd.it") {
            val canonical = page.selectFirst("link[rel=canonical]")?.attr("href")
                ?: page.selectFirst("meta[property=og:url]")?.attr("content")
            return canonical?.let(url::resolve)?.takeIf { it.host in sites && "comments" in it.pathSegments }
        }
        if ("comments" !in url.pathSegments && "gallery" !in url.pathSegments) return null
        val post = page.selectFirst("shreddit-post, [id^=t3_][id$=-embed-wrapper]")
        return post?.let { mediaIn(it, url) } ?: WebLink.image(url, page)?.takeIf { it.host in media }
    }

    override fun unavailable() =
        "Reddit не отдал изображение. Откройте картинку в Reddit и поделитесь ею или прямой ссылкой."
}
