package io.github.abesmon.gifomania.receiver

import android.app.Activity
import android.content.ClipDescription
import android.content.Intent
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.text.InputType
import android.view.DragEvent
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.inputmethod.InputContentInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.security.MessageDigest
import java.util.concurrent.Executors

/** Test-only recipient in a separate UID. No Internet or storage permissions. */
class ReceiverActivity : Activity() {
    private val reads = Executors.newSingleThreadExecutor()
    private lateinit var result: TextView
    private lateinit var image: ImageView
    private var mode = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        mode = intent.getIntExtra("mode", 0)
        val gap = (12 * resources.displayMetrics.density).toInt()
        val input = getSystemService(InputMethodManager::class.java)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(gap, gap, gap, gap)
            setBackgroundColor(0xff191a1e.toInt())
        }
        if (android.os.Build.VERSION.SDK_INT >= 35) root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(gap + bars.left, gap + bars.top, gap + bars.right, gap + bars.bottom)
            insets
        }
        root.addView(TextView(this).apply {
            text = "Gifomania   /   Тестовый чат"
            textSize = 21f
            setTextColor(Color.WHITE)
        })
        val editor = object : EditText(this) {
            override fun onCreateInputConnection(info: EditorInfo): InputConnection? {
                val connection = super.onCreateInputConnection(info) ?: return null
                if (mode == 1) return connection
                if (mode == 2) info.imeOptions = info.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                info.contentMimeTypes = if (mode == 4) arrayOf("image/gif") else arrayOf("image/*")
                return object : InputConnectionWrapper(connection, false) {
                    override fun commitContent(data: InputContentInfo, flags: Int, opts: Bundle?): Boolean {
                        if (flags and InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION == 0) {
                            result.text = "FAIL: missing read grant"
                            return false
                        }
                        data.requestPermission()
                        receive("IME", data.contentUri, data.description) { data.releasePermission() }
                        return true
                    }
                }
            }
        }
        fun configure() {
            editor.inputType = if (mode == 3) InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
                else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_SHORT_MESSAGE
            editor.setText(if (mode == 3) "test-only" else "Доброе утро, пора пить кофе")
            editor.setSelection(editor.text.length)
            editor.isSingleLine = true
            input.restartInput(editor)
        }
        configure()
        root.addView(editor, -1, -2)
        val controls = LinearLayout(this)
        fun action(name: String, call: () -> Unit) {
            controls.addView(Button(this).apply {
                text = name
                textSize = 12f
                isAllCaps = false
                setOnClickListener { call() }
            }, LinearLayout.LayoutParams(0, -2, 1f))
        }
        action("Поле") {
            mode = (mode + 1) % 5
            result.text = listOf("Фото", "Текст", "Приватно", "Пароль", "Только GIF")[mode]
            configure()
            editor.requestFocus()
            input.showSoftInput(editor, 0)
        }
        action("Метод") { input.showInputMethodPicker() }
        action("Два окна") {
            input.hideSoftInputFromWindow(editor.windowToken, 0)
            val client = Intent().setClassName("io.github.abesmon.gifomania.debug", "io.github.abesmon.gifomania.MainActivity")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT)
            startActivity(client)
        }
        root.addView(controls)
        val drop = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(gap, gap, gap, gap)
            setBackgroundColor(0xff24262a.toInt())
        }
        image = ImageView(this).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            visibility = View.GONE
        }
        drop.addView(image, LinearLayout.LayoutParams(-1, 0, 1f))
        result = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 16f
            setTextColor(0xffc5fa52.toInt())
            setPadding(0, gap, 0, 0)
            text = "Перенесите сюда изображение\nили вставьте из клавиатуры"
        }
        drop.addView(result, -1, -2)
        root.addView(drop, LinearLayout.LayoutParams(-1, 0, 1f))
        root.setOnDragListener { _, event ->
            when (event.action) {
                DragEvent.ACTION_DRAG_STARTED -> event.clipDescription?.hasMimeType("image/*") == true
                DragEvent.ACTION_DROP -> {
                    val permission = requestDragAndDropPermissions(event)
                    val uri = event.clipData.getItemAt(0).uri
                    if (permission == null || uri == null) {
                        result.text = "FAIL: missing URI or permission"
                        false
                    } else {
                        receive("DRAG", uri, event.clipDescription) { permission.release() }
                        true
                    }
                }
                else -> true
            }
        }
        setContentView(root)
        if (intent.action == Intent.ACTION_SEND) {
            @Suppress("DEPRECATION")
            val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            if (uri != null) receive("SHARE", uri, intent.clipData?.description) {}
        }
    }

    private fun receive(via: String, uri: Uri, description: ClipDescription?, done: () -> Unit) {
        reads.execute {
            var preview: Drawable? = null
            var signature: String? = null
            val report = try {
                require(uri.scheme == "content")
                val type = contentResolver.getType(uri) ?: error("missing type")
                require(type.startsWith("image/") && description?.hasMimeType(type) == true)
                val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { if (it.moveToFirst()) it.getString(0) else null }
                val digest = MessageDigest.getInstance("SHA-256")
                var size = 0
                contentResolver.openInputStream(uri)!!.use { stream ->
                    val buffer = ByteArray(32768)
                    while (true) {
                        val read = stream.read(buffer)
                        if (read == -1) break
                        size += read
                        require(size <= 100 * 1024 * 1024)
                        digest.update(buffer, 0, read)
                    }
                }
                val hash = digest.digest().joinToString("") { "%02x".format(it) }
                preview = ImageDecoder.decodeDrawable(ImageDecoder.createSource(contentResolver, uri)) { decoder, info, _ ->
                    val side = maxOf(info.size.width, info.size.height)
                    if (side > 800) decoder.setTargetSampleSize((side + 799) / 800)
                }
                signature = "$via OK\n$name   ·   $type\n$size bytes\n$hash"
                "$via OK   ·   $name   ·   $type"
            } catch (e: Exception) {
                "$via FAIL: ${e.javaClass.simpleName}"
            } finally { done() }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                (image.drawable as? AnimatedImageDrawable)?.stop()
                image.setImageDrawable(preview)
                image.visibility = if (preview == null) View.GONE else View.VISIBLE
                (preview as? AnimatedImageDrawable)?.start()
                result.text = report
                result.contentDescription = signature ?: report
                result.setOnClickListener {
                    result.text = if (result.text == report && signature != null) signature else report
                }
            }
        }
    }

    override fun onDestroy() {
        (image.drawable as? AnimatedImageDrawable)?.stop()
        reads.shutdownNow()
        super.onDestroy()
    }
}
