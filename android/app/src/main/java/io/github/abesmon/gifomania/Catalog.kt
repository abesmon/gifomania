package io.github.abesmon.gifomania

import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.util.Locale

private val uuid = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
private val extensions = mapOf(
    "image/gif" to "gif", "image/jpeg" to "jpg", "image/png" to "png",
    "image/webp" to "webp", "image/avif" to "avif"
)
private val endings = Regex("(ами|ями|ах|ях|ам|ям|ом|ем|ой|ою|ов|ев|[аеиуыяю])$")
private val russian = Regex("[а-я]+")
private val spaces = Regex("\\s+")

fun normalized(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFKC)
    .lowercase(Locale.ROOT).replace('ё', 'е').replace("\uFE0F", "").trim()

fun searchTerms(input: String): List<String> = normalized(input).split(spaces).map { part ->
    val word = part.removePrefix("#")
    if (russian.matches(word)) word.replace(endings, "").takeIf { it.length >= 4 } ?: word else word
}.filter(String::isNotEmpty)

private fun JSONArray?.strings() = List(this?.length() ?: 0) { this!!.getString(it) }

data class Folder(val id: String, val name: String, val color: String, val count: Int) {
    companion object {
        fun parse(data: JSONObject) = Folder(
            data.getString("id").also { require(uuid.matches(it)) }, data.getString("name"),
            data.optString("color", "violet"), data.optInt("count")
        )
    }
}

data class Reaction(
    val id: String, val title: String, val filename: String, val mime: String, val kind: String,
    val size: Long, val width: Int, val height: Int, val duration: Int, val description: String,
    val tags: List<String>, val vibe: String, val emoji: String, val favorite: Boolean, val folders: List<String>
) {
    val suffix get() = extensions.getValue(mime)
    val original get() = "/api/v1/gifs/$id/original.$suffix"
    val preview get() = "/api/v1/gifs/$id/preview.webp"
    val indexed = normalized("$title $description $filename ${tags.joinToString(" ")} $vibe $emoji")
    val category get() = when (kind) {
        "meme" -> "Мем"
        "sticker" -> "Стикер"
        "gif" -> "Гифка"
        else -> "Картинка"
    }

    companion object {
        fun parse(data: JSONObject): Reaction {
            val id = data.getString("id")
            require(uuid.matches(id))
            val type = data.getString("mimeType")
            require(type in extensions)
            val item = Reaction(
                id, data.getString("title"), data.getString("filename"), type, data.getString("kind"),
                data.getLong("size"), data.getInt("width"), data.getInt("height"), data.optInt("durationMs"),
                data.optString("description"), data.optJSONArray("tags").strings(), data.optString("vibe"),
                data.optString("emoji"), data.optBoolean("favorite"), data.optJSONArray("collectionIds").strings()
            )
            require(item.size in 1..100L * 1024 * 1024 && item.width > 0 && item.height > 0)
            // Only the server's documented same-origin media routes may receive credentials.
            require(data.getString("fileUrl") == item.original && data.getString("previewUrl") == item.preview)
            return item
        }
    }
}

data class Selection(val scope: String = ALL, val kind: String = "", val query: String = "") {
    fun applyTo(items: List<Reaction>): List<Reaction> {
        val terms = searchTerms(query)
        return items.filter { item ->
            (scope == ALL || (scope == FAVORITES && item.favorite) || scope in item.folders) &&
                (kind.isEmpty() || item.kind == kind) && terms.all { it in item.indexed }
        }
    }

    companion object {
        const val ALL = "all"
        const val FAVORITES = "favorites"
        const val CONTEXT = "context"
    }
}

// The draft is used once, in memory, to rank metadata already on this device.
// No draft or extracted word is sent to the API or retained between editors.
object Suggestions {
    private val separators = Regex("[^\\p{L}\\p{M}\\p{So}]+")
    private val common = setOf(
        "тебя", "тебе", "меня", "тоже", "себя", "сейчас", "вроде", "если", "очень", "просто",
        "такой", "такая", "уже", "когда", "только", "было", "есть", "будет", "может", "чтобы",
        "надо", "тогда", "куда", "даже", "там", "это", "как", "так", "что", "with", "from", "that", "this"
    )
    private val cues = listOf(
        "спасиб благодар спасибки thanks thank" to "спасибо благодар ❤️ одобрен обним",
        "супер круто молодец отличн нравит одобря соглас отлично класс great nice yes" to "одобр класс отличн радость 👍 восторг",
        "утро доброго кофей кофе просну morning coffee" to "утро кофе просну ☕ сон",
        "работ дедлайн занят устал отчёт созвон задач deadline work" to "работ дедлайн паника жиза устал",
        "смешно ахах хаха лол lol haha ржу" to "смешно смех 😂 🤣",
        "отдых отпуск выходн расслаб chill" to "чилл отдых дзен отпуск 😎",
        "люблю обним скуча целую love hugs" to "любов обним мило сердеч ❤ 🥰",
        "груст плачу печал обидн sad sorry" to "груст слезы плачу 😢 😭",
        "сон спать спи ночи sleepy sleep" to "сон спать ночь 😴",
        "офиг шок ничего себе удивл ого wow" to "шок удивлен 😱 вау",
        "злю бесит злость ярост angry" to "злость ярост злой 😡",
        "поздрав праздник ура birthday party" to "праздник вечерин радость поздрав 🥳"
    ).map { (triggers, hints) -> normalized(triggers).split(" ") to hints.split(" ") }

    fun rank(items: List<Reaction>, draft: CharSequence): List<Reaction> {
        val words = normalized(draft.takeLast(96).toString()).split(separators)
            .filter { it.isNotBlank() && it !in common && (it.length >= 3 || it.any { c -> !c.isLetter() }) }
            .takeLast(8)
        if (words.isEmpty()) return emptyList()
        val hints = cues.filter { (triggers, _) -> words.any { word -> triggers.any { word.startsWith(it) } } }
            .flatMap { it.second }.distinct()
        val direct = searchTerms(words.joinToString(" ")).distinct()
        return items.mapNotNull { item ->
            val score = direct.count { it in item.indexed } * 5 + hints.count { it in item.indexed }
            if (score == 0) null else item to score
        }.sortedByDescending { it.second }.take(32).map { it.first }
    }
}
