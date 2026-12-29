package io.github.abesmon.gifomania

import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.AnimatedImageDrawable
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.descendants
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest

/** Run via verify-device.mjs, which supplies an isolated loopback server. */
@RunWith(AndroidJUnit4::class)
class DeviceTest {
    private val device = InstrumentationRegistry.getInstrumentation().targetContext
    private val args = InstrumentationRegistry.getArguments()

    @Test fun permissionsAreScoped() {
        @Suppress("DEPRECATION")
        val details = device.packageManager.getPackageInfo(device.packageName,
            PackageManager.GET_SERVICES or PackageManager.GET_PROVIDERS)
        val keyboard = details.services.orEmpty().first { it.name.endsWith(".ReactionKeyboard") }
        assertEquals("android.permission.BIND_INPUT_METHOD", keyboard.permission)
        assertTrue(keyboard.exported)
        val files = details.providers.orEmpty().first { it.authority == device.packageName + ".media" }
        assertTrue(files.grantUriPermissions)
        assertFalse(files.exported)
        for ((action, type) in listOf(Intent.ACTION_SEND to "text/plain", Intent.ACTION_SEND to "image/gif",
            Intent.ACTION_SEND_MULTIPLE to "image/png")) {
            val intent = Intent(action).setType(type).setPackage(device.packageName)
            val target = intent.resolveActivity(device.packageManager)
            assertEquals(ImportActivity::class.java.name, target?.className)
        }
    }

    /** Only run against an empty debug installation. Never replace a user's account. */
    private suspend fun verifyHome(endpoint: String) {
        val app = device.library
        val initial = withTimeout(10_000) { app.state.first { it.ready } }
        check(initial.account == null) { "Use --fresh-ui only on a signed-out debug installation" }
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            try {
                scenario.onActivity { activity ->
                    val views = activity.findViewById<ViewGroup>(android.R.id.content).descendants
                    val inputs = views.filterIsInstance<EditText>().toList()
                    assertEquals(3, inputs.size)
                    inputs[0].setText(endpoint)
                    inputs[1].setText("android")
                    inputs[2].setText(args.getString("fixturePassword"))
                    val button = views.filterIsInstance<TextView>().first { it.text.toString() == "Подключиться" }
                    assertTrue((button.parent as View).performClick())
                }
                val loaded = withTimeout(15_000) {
                    app.state.first { it.account?.origin == endpoint && it.catalog != null }
                }
                assertEquals(5, loaded.catalog!!.items.size)
                instrumentation.waitForIdleSync()
                scenario.onActivity { activity ->
                    val views = activity.findViewById<ViewGroup>(android.R.id.content).descendants
                    val adapter = views.filterIsInstance<RecyclerView>().single().adapter!!
                    assertEquals(5, adapter.itemCount)
                    val search = views.filterIsInstance<EditText>().single()
                    search.setText("кофе")
                    assertEquals(1, adapter.itemCount)
                    search.text.clear()
                    assertEquals(5, adapter.itemCount)
                }
                verifyIncoming(device)
            } finally {
                instrumentation.runOnMainSync {
                    if (app.state.value.account?.origin == endpoint) app.disconnect()
                }
                withTimeout(10_000) { app.state.first { it.ready && it.account == null } }
            }
        }
    }

    @Test fun serverAndDevice() {
        assumeTrue(args.containsKey("fixturePort"))
        runBlocking {
            val endpoint = "http://127.0.0.1:" + args.getString("fixturePort")!!.toInt()
            val account = Server.login(endpoint, "android", args.getString("fixturePassword")!!)
            val server = Server(account)
            val key = Server.withKey(endpoint, args.getString("fixtureKey")!!)
            val tokenServer = Server(key)
            val media = MediaCache(device, server) { error("Unexpected expired session") }
            val vault = Vault(device, "test-vault")
            try {
                assertEquals("android", account.name)
                assertEquals(account.name, key.name)
                vault.save(account)
                val encrypted = File(device.noBackupFilesDir, "test-vault").readBytes().decodeToString()
                assertFalse(encrypted.contains(account.secret))
                assertEquals(account.secret, vault.restore()!!.secret)
                val catalog = Catalog.parse(server.fetchCatalog())
                assertEquals(4, catalog.items.size)
                assertEquals(1, catalog.folders.size)
                val cat = catalog.items.first { it.filename == "cat.gif" }
                val folder = catalog.folders.single()
                assertTrue(folder.id in cat.folders)
                assertEquals("coffee.jpg", Suggestions.rank(catalog.items, "Доброе утро, пора пить кофе").first().filename)
                assertTrue(media.display(cat, 500) is AnimatedImageDrawable)
                val resolver = device.contentResolver
                for (item in catalog.items) {
                    assertTrue(media.thumbnail(item).width > 0)
                    val uri = media.prepare(item).uri
                    assertEquals("content", uri.scheme)
                    assertEquals(item.mime, resolver.getType(uri))
                    val bytes = resolver.openInputStream(uri)!!.use { it.readBytes() }
                    assertEquals(item.size, bytes.size.toLong())
                    val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
                    assertEquals(args.getString("sha_" + item.filename.substringBefore('.')), digest)
                }
                assertTrue(server.edit(cat, JSONObject().put("favorite", true)).favorite)
                tokenServer.membership(cat.id, folder.id, false)
                val gif = Catalog.parse(server.fetchCatalog()).items.first { it.id == cat.id }
                assertTrue(gif.favorite)
                assertTrue(gif.folders.isEmpty())
                val upload = android.util.Base64.decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", 0)
                    .toRequestBody("image/gif".toMediaType())
                assertTrue(server.upload("tiny.gif", upload, null))
                assertFalse(server.upload("again.gif", upload, folder.id))
                val after = Catalog.parse(tokenServer.fetchCatalog())
                assertEquals(5, after.items.size)
                assertTrue(after.items.first { it.filename == "tiny.gif" }.folders.contains(folder.id))
                server.logout()
                val error = runCatching { server.fetchCatalog() }.exceptionOrNull()
                assertTrue(error is Problem && error.expired)
                if (args.getString("freshUi") == "true") verifyHome(endpoint)
            } finally {
                vault.clear()
                media.close()
                File(device.cacheDir, "thumbs/${account.instance}").deleteRecursively()
                File(device.cacheDir, "outgoing/${account.instance}").deleteRecursively()
            }
        }
    }
}
