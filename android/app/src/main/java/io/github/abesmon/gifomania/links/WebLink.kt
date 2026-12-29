package io.github.abesmon.gifomania.links

import okhttp3.HttpUrl
import org.jsoup.nodes.Document

// Only use explicit preview metadata. The first <img> is often an avatar or a tracking pixel.
internal object WebLink : LinkHandler {
    override fun accepts(url: HttpUrl) = true
    override fun image(url: HttpUrl, page: Document): HttpUrl? {
        val tags = page.select("meta[property], meta[name], link[rel=image_src]")
        for (key in listOf("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src", "image_src")) {
            for (tag in tags) {
                if (!listOf("property", "name", "rel").any { tag.attr(it).equals(key, ignoreCase = true) }) continue
                val path = tag.attr(if (key == "image_src") "href" else "content").trim()
                if (path.isNotEmpty()) url.resolve(path)?.takeIf { it.isHttps }?.let { return it }
            }
        }
        return null
    }
}
