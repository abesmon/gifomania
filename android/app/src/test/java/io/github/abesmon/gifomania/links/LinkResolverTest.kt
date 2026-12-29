package io.github.abesmon.gifomania.links

import io.github.abesmon.gifomania.Problem
import io.github.abesmon.gifomania.sharedLinks
import io.github.abesmon.gifomania.stageImage
import kotlinx.coroutines.runBlocking
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.jsoup.nodes.Document
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.UnknownHostException

class LinkResolverTest {
    private val short = "https://www.reddit.com/r/Example/s/abcdef1234"
    private val comment = "https://www.reddit.com/r/Example/comments/123post/comment/123comment/"
    private val embed = comment.replace("www.", "embed.")
    private val preview = "https://cf.preview.redd.it/abcd5678efgh1.png?width=320&auto=webp&s=sig"
    private val original = "https://i.redd.it/abcd5678efgh1.png"
    private val cover = "https://i.redd.it/cover12345.png"
    private val seen = mutableListOf<String>()
    private fun resolve(input: String, responses: Map<String, Resource>): String = runBlocking {
        val reader = LinkReader { url, _ ->
            seen += url.toString()
            responses[url.toString()] ?: error("Unexpected request to $url")
        }
        LinkResolver(reader = reader).download(input.toHttpUrl(), File("unused")).toString()
    }

    @Test fun shortLinkAndAndroidPreviewPickTheSameOriginalFromTheRightReply() {
        val html = """
            <meta property="og:image" content="$cover">
            <div id="t1_earlier-post-rtjson-content"><img src="$cover"></div>
            <div id="t1_123comment-embed-wrapper">
              <div id="t1_123comment-post-rtjson-content">
                <figure><a href="https://preview.redd.it/article-title-v0-abcd5678efgh1.png?width=320&amp;s=f">
                  <img src="$preview">
                </a></figure>
              </div>
            </div>
        """
        val responses = mapOf(short to Resource.Redirect((comment + "?utm_source=share").toHttpUrl()),
            embed to Resource.Page(html), original to Resource.Picture)
        assertEquals(original, resolve(short, responses))
        assertEquals(listOf(short, embed, original), seen)
        assertEquals(original, resolve(preview, responses))
        assertEquals(original, resolve(comment.replace("/comment/", "/title/"), responses))
        assertEquals(original, resolve("https://www.reddit.com/media?url=" +
            "https%3A%2F%2Fpreview.redd.it%2Fabcd5678efgh1.png", responses))
    }

    @Test fun commentCannotFallBackToPostCoverOrOtherReplies() {
        val page = Resource.Page("""<meta property="og:image" content="$cover">
            <shreddit-comment thingid="t1_123comment">
              <shreddit-comment thingid="t1_child"><div slot="comment"><img src="$cover"></div></shreddit-comment>
            </shreddit-comment>""")
        assertThrows(Problem::class.java) { resolve(comment, mapOf(embed to page, comment to page)) }
        assertEquals(listOf(embed, comment), seen)
    }

    @Test fun redirectLosingTheRequestedCommentCannotSilentlySelectThePostOrAnotherReply() {
        val post = "https://www.reddit.com/r/Example/comments/123post/title/"
        val wrong = comment.replace("123comment", "456other")
        assertThrows(Problem::class.java) {
            resolve(comment, mapOf(embed to Resource.Redirect(post.toHttpUrl()), comment to Resource.Redirect(wrong.toHttpUrl())))
        }
        assertEquals(listOf(embed, comment), seen)
    }

    @Test fun publicRequestsAdvertiseImagesAndCarryNoGifomaniaSession() {
        val request = publicRequest(original.toHttpUrl())
        assertEquals("*/*", request.header("Accept"))
        assertNull(request.header("Authorization"))
        assertNull(request.header("Cookie"))
        assertTrue(request.header("User-Agent")!!.contains("Gifomania"))
    }

    @Test fun dnsSupportsVpnAndNat64WithoutAdmittingLocalNetworks() {
        fun fake(vararg ips: String) = object : Dns {
            override fun lookup(hostname: String) = ips.map { InetAddress.getByName(it) }
        }
        val site = original.toHttpUrl().host
        val vpn = fake("198.18.1.2", "192.168.0.1")
        assertThrows(UnknownHostException::class.java) { PublicDns(vpn) { false }.lookup(site) }
        assertEquals("198.18.1.2", PublicDns(vpn) { true }.lookup(site).single().hostAddress)
        assertTrue(publicAddress(InetAddress.getByName("64:ff9b::101:101")))
        val local = fake("10.0.0.1", "::1", "192.168.1.1", "169.254.169.254")
        assertThrows(UnknownHostException::class.java) { PublicDns(local) { true }.lookup(site) }
        val mixed = fake("10.0.0.1", "1.1.1.1", "198.18.0.1")
        assertEquals("1.1.1.1", PublicDns(mixed) { true }.lookup(site).single().hostAddress)
    }

    @Test fun retryUsesTheSameHostnameAndAppliesTheSameAddressRules() {
        val site = original.toHttpUrl().host
        val failed = object : Dns {
            override fun lookup(hostname: String): List<InetAddress> = throw UnknownHostException()
        }
        fun retryWith(address: String) = PublicDns(failed, { host ->
            assertEquals(site, host)
            listOf(InetAddress.getByName(address))
        }) { false }
        assertEquals("1.1.1.1", retryWith("1.1.1.1").lookup(site).single().hostAddress)
        assertThrows(PrivateAddress::class.java) { retryWith("192.168.1.1").lookup(site) }
        val private = object : Dns {
            override fun lookup(hostname: String) = listOf(InetAddress.getByName("127.0.0.1"))
        }
        val protected = PublicDns(private, { error("Must not retry a private result") }) { false }
        assertThrows(PrivateAddress::class.java) { protected.lookup(site) }
    }

    @Test fun usesSignedPreviewWhenOriginalUnavailable() {
        assertEquals(preview, resolve(preview, mapOf(original to Resource.Unavailable, preview to Resource.Picture)))
        assertEquals(listOf(original, preview), seen)
    }

    @Test fun trackingAddedByTheShareSheetDoesNotBreakSignedRedditPreviews() {
        val shared = preview.replace("?width", "?utm_source=share&utm_medium=android_app&width")
        val mirror = preview.replace("cf.preview", "preview")
        assertEquals(mirror, resolve(shared, mapOf(original to Resource.Unavailable,
            preview to Resource.Unavailable, mirror to Resource.Picture)))
        assertEquals(listOf(original, preview, mirror), seen)
    }

    @Test fun registryCanHandleANewSourceAfterARedirect() = runBlocking {
        val extra = object : LinkHandler {
            override fun accepts(url: HttpUrl) = url.host == "album.example"
            override fun image(url: HttpUrl, page: Document) = page.selectFirst("figure")?.attr("data-full")?.let(url::resolve)
        }
        val responses = listOf(Resource.Redirect("https://album.example/1".toHttpUrl()),
            Resource.Page("""<figure data-full="/photo"></figure>"""), Resource.Picture)
        val resolver = LinkResolver(listOf(extra), LinkReader { url, _ ->
            seen += url.toString()
            responses[seen.lastIndex]
        })
        val result = resolver.download("https://short.example/link".toHttpUrl(), File("unused"))
        assertEquals("https://album.example/photo", result.toString())
    }

    @Test fun publicPagesResolveRelativeEntitiesButNotArbitraryIcons() {
        val page = "https://page.example/gallery/meme"
        val image = "https://page.example/art?x=1&y=2"
        for (tag in listOf("""<meta content="../art?x=1&amp;y=2" property="og:image">""",
            """<meta name="twitter:image" content="/art?x=1&amp;y=2">""")) {
            assertEquals(image, resolve(page, mapOf(page to Resource.Page(tag), image to Resource.Picture)))
        }
        assertThrows(Problem::class.java) { resolve(page, mapOf(page to Resource.Page("<img src='/avatar'>"))) }
    }

    @Test fun rejectsUnknownRedditHostsUnsafeLinksAndPrivateAddresses() {
        assertFalse(RedditLink.accepts("https://preview.redd.it.attacker.example/cat.png".toHttpUrl()))
        for (link in listOf("http://test.example/1", "https://user:pass@test.example/1", "https://localhost/a",
            "https://127.0.0.1/a", "https://[::1]/a", "https://198.18.0.1/a", "https://test.local/a", "https://127.0.0.1:8080/a", "https://intranet/a")) {
            assertThrows(Problem::class.java) { checkLink(link.toHttpUrl()) }
        }
        for (address in listOf("127.0.0.1", "::1", "::ffff:127.0.0.1", "169.254.169.254", "10.0.0.1",
            "192.168.0.12", "100.64.1.2", "fc00::1", "fe80::1", "224.0.0.1", "0.0.0.0",
            "198.18.0.1", "64:ff9b::c0a8:101")) {
            assertFalse(address, publicAddress(InetAddress.getByName(address)))
        }
        assertTrue(publicAddress(InetAddress.getByName("1.1.1.1")))
        val page = "https://test.example/"
        assertThrows(Problem::class.java) { resolve(page, mapOf(page to Resource.Redirect("http://localhost/".toHttpUrl()))) }
        assertThrows(Problem::class.java) { resolve(page, mapOf(page to Resource.Redirect(page.toHttpUrl()))) }
        assertEquals(listOf(page, page), seen)
    }

    @Test fun requestBudgetBoundsRedirectsAndChainsOfHtmlPages() {
        val hops = (0..10).map { "https://site.example/page/$it" }
        val redirects = hops.zipWithNext().associate { (from, to) -> from to Resource.Redirect(to.toHttpUrl()) }
        assertThrows(Problem::class.java) { resolve(hops.first(), redirects) }
        assertEquals(hops.take(9), seen)
        seen.clear()
        val pages = hops.zipWithNext().associate { (from, to) ->
            from to Resource.Page("""<meta property="og:image" content="$to">""")
        }
        assertThrows(Problem::class.java) { resolve(hops.first(), pages) }
        assertEquals(hops.take(3), seen)
    }

    @Test fun dnsFailureCanFallBackToASignedPreviewWithoutLeakingTheRequest() = runBlocking {
        val resolver = LinkResolver(reader = LinkReader { url, _ ->
            if (url.host == "i.redd.it") throw UnknownHostException("private-url")
            Resource.Picture
        })
        assertEquals(preview, resolver.download(preview.toHttpUrl(), File("unused")).toString())
        val failure = runCatching { resolver.download(original.toHttpUrl(), File("unused")) }.exceptionOrNull()
        assertTrue(failure is Problem)
        assertTrue(failure!!.message!!.contains("DNS"))
        assertFalse(failure.message!!.contains("private-url"))
    }

    @Test fun extractsOnlyDistinctWebLinksFromSharedText() {
        assertEquals(listOf(preview, short), sharedLinks("Посмотри ($preview).\n$short, $short!").map(HttpUrl::toString))
        assertEquals(listOf(preview), sharedLinks(preview.replace("&", "\\&")).map(HttpUrl::toString))
        assertTrue(sharedLinks("file:///data/test content://a/test").isEmpty())
        assertEquals("https://example.org/a", sharedLinks("http://example.org/a").single().toString())
        assertTrue(sharedLinks("http://example.org:9090/a").isEmpty())
    }

    @Test fun stagingRejectsHtmlTruncationAndOversizeWithoutTrustingMime() {
        val file = File.createTempFile("image", ".tmp")
        try {
            val gif = "GIF89a123456test".toByteArray()
            assertFalse(stageImage("<html>no image</html>".byteInputStream(), -1, file) { true })
            assertEquals(0L, file.length())
            assertThrows(Problem::class.java) { stageImage(gif.inputStream(), 200_000_000, file) { true } }
            assertThrows(Problem::class.java) { stageImage(gif.inputStream(), 456, file) { true } }
            assertThrows(IOException::class.java) { stageImage(gif.inputStream(), -1, file) { false } }
            assertTrue(stageImage(gif.inputStream(), -1, file) { true })
            assertArrayEquals(gif, file.readBytes())
        } finally {
            file.delete()
        }
    }
}
