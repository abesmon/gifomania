package io.github.abesmon.gifomania

import android.text.InputType
import android.view.inputmethod.EditorInfo
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class CatalogTest {
    private val folder = UUID.randomUUID().toString()
    private val coffee = Reaction(UUID.randomUUID().toString(), "Кофе", "утро.jpg", "image/jpeg", "meme",
        2048, 400, 480, 0, "Чашка с совой", listOf("работа", "утро"), "Жиза", "☕", true, listOf(folder))
    private val cat = coffee.copy(id = UUID.randomUUID().toString(), title = "Котёнок", filename = "cat.gif", mime = "image/gif",
        kind = "gif", favorite = false, description = "На клавиатуре", tags = listOf("животные"),
        vibe = "Уют", emoji = "🐈", folders = emptyList())
    private val items = listOf(cat, coffee)

    @Test fun normalizesLikeServer() {
        assertEquals(listOf(cat), Selection(query = "котенок #животные клавиатура").applyTo(items))
        assertEquals(listOf(coffee), Selection(query = "☕️ ЖИЗА совой").applyTo(items))
        assertEquals(items, Selection(query = "  ").applyTo(items))
        assertEquals(emptyList<Reaction>(), Selection(query = "кофе котенок").applyTo(items))
    }

    @Test fun scopesIntersect() {
        assertEquals(listOf(coffee), Selection(scope = folder).applyTo(items))
        assertEquals(listOf(coffee), Selection(scope = Selection.FAVORITES, kind = "meme", query = "работа").applyTo(items))
        assertTrue(Selection(scope = folder, kind = "gif").applyTo(items).isEmpty())
        assertEquals(listOf(cat), Selection(kind = "gif").applyTo(items))
    }

    @Test fun ranksLocallyAndLimitsWindow() {
        assertEquals(coffee, Suggestions.rank(items, "Доброе утро! А где мой кофе?").first())
        assertEquals(cat, Suggestions.rank(items, "🐈").first())
        assertEquals(cat, Suggestions.rank(items, "где моя клавиатура").first())
        assertTrue(Suggestions.rank(items, "Кофе " + " ".repeat(96)).isEmpty())
        assertTrue(Suggestions.rank(items, "что это").isEmpty())
    }

    @Test fun privacyGates() {
        val chat = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_SHORT_MESSAGE
        assertTrue(InputPolicy.suggestions(true, chat, 0))
        assertFalse(InputPolicy.suggestions(false, chat, 0))
        assertFalse(InputPolicy.suggestions(true, chat, EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING))
        assertFalse(InputPolicy.suggestions(true, InputType.TYPE_CLASS_PHONE, 0))
        for (type in listOf(InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
            InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)) {
            val input = InputType.TYPE_CLASS_TEXT or type or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            assertTrue(InputPolicy.password(input))
            assertFalse(InputPolicy.suggestions(true, input, 0))
        }
        assertTrue(InputPolicy.password(InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD))
    }

    @Test fun originDoesNotAllowCredentialsOrOffDeviceHttp() {
        assertEquals("https://gif.example.org", serverOrigin(" gif.example.org/ "))
        if (BuildConfig.DEBUG) assertEquals("http://127.0.0.1:38413", serverOrigin("http://127.0.0.1:38413/"))
        else assertThrows(Problem::class.java) { serverOrigin("http://127.0.0.1:38413/") }
        for (url in listOf("https://a:pwd@test.example", "https://gif.example.org/api/v1",
            "http://gif.example.org", "https://example.org?q=x", "https://example.org#name",
            "ftp://example.org", "http://localhost.evil.test", "file:///tmp/a", "")) {
            assertThrows(url, Problem::class.java) { serverOrigin(url) }
        }
    }

    @Test fun onlyKnownMediaPathsCanBeFetched() {
        val json = JSONObject().put("id", cat.id).put("title", cat.title).put("filename", cat.filename)
            .put("size", cat.size).put("kind", cat.kind).put("width", cat.width).put("height", cat.height)
            .put("mimeType", cat.mime).put("fileUrl", cat.original).put("previewUrl", cat.preview)
        assertEquals(cat.original, Reaction.parse(json).original)
        val page = JSONObject().put("items", JSONArray().put(json).put(json)).put("collections", JSONArray())
        assertEquals(1, Catalog.parse(page).items.size)
        assertThrows(IllegalArgumentException::class.java) { Reaction.parse(JSONObject(json.toString()).put("id", "../token")) }
        assertThrows(IllegalArgumentException::class.java) { Reaction.parse(JSONObject(json.toString()).put("fileUrl", "//example.org/a.gif")) }
        assertThrows(IllegalArgumentException::class.java) { Reaction.parse(JSONObject(json.toString()).put("previewUrl", "/api/v1/tokens")) }
        assertThrows(IllegalArgumentException::class.java) { Reaction.parse(JSONObject(json.toString()).put("size", 0)) }
    }
}
