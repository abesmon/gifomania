package io.github.abesmon.gifomania

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import androidx.core.graphics.drawable.toDrawable
import android.text.InputFilter
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.graphics.PathParser
import kotlin.math.roundToInt

const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
val bg = 0xff101113.toInt()
val panel = 0xff191a1e.toInt()
val raised = 0xff25262c.toInt()
val outline = 0xff34353a.toInt()
val ink = 0xfff7f7f8.toInt()
val muted = 0xffaaaeb9.toInt()
val lime = 0xffc5fa52.toInt()
val limeBg = 0xff2a321f.toInt()
val coral = 0xffff8795.toInt()
val violet = 0xffbe9cff.toInt()
private val folderColors = mapOf(
    "violet" to violet, "blue" to 0xff77caff.toInt(), "mint" to 0xff61dcb3.toInt(),
    "yellow" to 0xffffcf66.toInt(), "orange" to 0xffff956e.toInt(), "pink" to 0xfff38dbf.toInt()
)
val Folder.tint get() = folderColors[color] ?: violet

enum class Icon(val path: String, val filled: Boolean = false) {
    SEARCH("M10.5,3 A7.5,7.5 0,1 1,10.49,3 M16,16 L21,21"),
    CLOSE("M6,6 L18,18 M18,6 L6,18"),
    CHECK("M4,12 L10,18 L20,6"),
    FOLDER("M3,5 Q3,4 5,4 L9,4 L12,7 L19,7 Q21,7 21,9 L21,18 Q21,20 19,20 L5,20 Q3,20 3,18 Z"),
    HEART("M12,21 C10,19 2,14 2,8 A5.5,5.5 0,0 1,12,5 A5.5,5.5 0,0 1,22,8 C22,14 14,19 12,21 Z"),
    LIKED(HEART.path, true),
    UPLOAD("M12,15 V3 M6,9 L12,3 L18,9 M4,15 V19 Q4,21 6,21 H18 Q20,21 20,19 V15"),
    GRID("M3,3 H10 V10 H3 Z M14,3 H21 V10 H14 Z M14,14 H21 V21 H14 Z M3,14 H10 V21 H3 Z"),
    KEYBOARD("M4,5 H20 Q22,5 22,7 V17 Q22,19 20,19 H4 Q2,19 2,17 V7 Q2,5 4,5 Z M6,9 h0.1 M10,9 h0.1 M14,9 h0.1 M18,9 h0.1 M6,12 h0.1 M10,12 h0.1 M14,12 h0.1 M18,12 h0.1 M8,15 h8"),
    GLOBE("M12,2 A10,10 0,1 1,11.99,2 M2,12 H22 M12,2 C5,8 5,16 12,22 C19,16 19,8 12,2"),
    FILTER("M3,8 H13 M17,8 H21 M3,16 H7 M11,16 H21 M15,6 A2,2 0,1 1,14.99,6 M9,14 A2,2 0,1 1,8.99,14"),
    REFRESH("M20,5 V10 H15 M20,10 A8.5,8.5 0,1 0,19,17"),
    CHEVRON("M9,6 L15,12 L9,18"),
    BACK("M20,12 H4 M11,5 L4,12 L11,19"),
    DELETE("M9,5 H20 Q22,5 22,7 V17 Q22,19 20,19 H9 L2,12 Z M12,9 L18,15 M18,9 L12,15"),
    SHARE("M18,2 A3,3 0,1 1,17.99,2 M18,16 A3,3 0,1 1,17.99,16 M6,9 A3,3 0,1 1,5.99,9 M9,11 L15,6 M9,13 L15,18"),
    LOCK("M6,10 H18 Q20,10 20,12 V19 Q20,21 18,21 H6 Q4,21 4,19 V12 Q4,10 6,10 Z M8,10 V7 A4,4 0,0 1,16,7 V10 M12,15 V16"),
    SPARK("M10,4 L12.5,10.5 L19,13 L12.5,15.5 L10,22 L7.5,15.5 L1,13 L7.5,10.5 Z M19,2 V8 M16,5 H22"),
    HIDE("M3,8 L12,17 L21,8"),
    EYE("M2,12 Q12,-3 22,12 Q12,27 2,12 Z M12,9 A3,3 0,1 1,11.99,9"),
    PLUS("M4,12 H20 M12,4 V20"),
    LOGOUT("M10,3 H5 Q3,3 3,5 V19 Q3,21 5,21 H10 M9,12 H21 M16,7 L21,12 L16,17"),
    IMAGE("M5,3 H19 Q21,3 21,5 V19 Q21,21 19,21 H5 Q3,21 3,19 V5 Q3,3 5,3 Z M3,17 L8,12 L14,18 M12,16 L18,10 L21,13 M9,7 h0.1")
}

fun Context.dp(value: Int) = if (value <= 0) value else (value * resources.displayMetrics.density).roundToInt()
fun View.pad(x: Int, y: Int = x) = setPadding(context.dp(x), context.dp(y), context.dp(x), context.dp(y))

fun Context.box(color: Int, radius: Int = 14, stroke: Int? = null) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radius).toFloat()
    if (stroke != null) setStroke(dp(1), stroke)
}

fun View.clickableBox(color: Int = Color.TRANSPARENT, radius: Int = 12, stroke: Int? = null, action: () -> Unit) {
    val ripple = if (color == lime) 0x33000000 else 0x2effffff
    background = RippleDrawable(ColorStateList.valueOf(ripple), context.box(color, radius, stroke), context.box(ink, radius))
    setOnClickListener { action() }
    isFocusable = true
}

class Glyph(context: Context, icon: Icon, tint: Int, private val side: Int) : View(context) {
    private var vector = PathParser.createPathFromPathData(icon.path)
    var symbol = icon
        set(value) {
            field = value
            vector = PathParser.createPathFromPathData(value.path)
            invalidate()
        }
    var tint = tint
        set(value) { field = value; invalidate() }
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeWidth = 1.9f
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        pen.color = tint
        pen.style = if (symbol.filled) Paint.Style.FILL else Paint.Style.STROKE
        val size = context.dp(side).toFloat()
        canvas.translate((width - size) / 2, (height - size) / 2)
        canvas.scale(size / 24, size / 24)
        canvas.drawPath(vector, pen)
    }
    override fun getAccessibilityClassName() = if (isClickable) "android.widget.Button" else super.getAccessibilityClassName()
}

fun Context.icon(icon: Icon, label: String, color: Int = ink, size: Int = 21, action: () -> Unit) =
    Glyph(this, icon, color, size).apply {
        contentDescription = label
        clickableBox(action = action)
    }

fun Context.mark() = ImageView(this).apply { setImageResource(R.drawable.mark) }

fun Context.label(value: String, size: Int = 15, color: Int = ink, bold: Boolean = false) = TextView(this).apply {
    text = value
    textSize = size.toFloat()
    setTextColor(color)
    includeFontPadding = false
    setLineSpacing(0f, 1.09f)
    if (bold) {
        typeface = Typeface.create(Typeface.SANS_SERIF, 700, false)
        letterSpacing = -.025f
    }
}

fun TextView.oneLine() = apply {
    setSingleLine()
    ellipsize = TextUtils.TruncateAt.END
}

fun Context.row() = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
fun Context.column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

fun <T : View> LinearLayout.put(view: T, w: Int = MATCH, h: Int = WRAP, weight: Float = 0f, start: Int = 0, top: Int = 0): T {
    addView(view, LinearLayout.LayoutParams(context.dp(w), context.dp(h), weight).apply {
        marginStart = context.dp(start)
        topMargin = context.dp(top)
    })
    return view
}

fun <T : View> FrameLayout.layer(view: T, w: Int = MATCH, h: Int = MATCH, gravity: Int = Gravity.CENTER, margin: Int = 0): T {
    addView(view, FrameLayout.LayoutParams(context.dp(w), context.dp(h), gravity).apply {
        val px = context.dp(margin)
        setMargins(px, px, px, px)
    })
    return view
}

fun Context.action(label: String, icon: Icon? = null, primary: Boolean = false, click: () -> Unit): LinearLayout {
    val tint = if (primary) bg else ink
    return row().apply {
        gravity = Gravity.CENTER
        minimumHeight = dp(48)
        clickableBox(if (primary) lime else raised, 14, action = click)
        pad(14, 6)
        if (icon != null) put(Glyph(context, icon, tint, 19), 20, 22)
        put(context.label(label, 15, tint, true).oneLine(), WRAP, WRAP, start = if (icon == null) 0 else 8)
    }
}

fun Context.field(hintText: String, type: Int = InputType.TYPE_CLASS_TEXT, max: Int = 256) = EditText(this).apply {
    hint = hintText
    textSize = 16f
    inputType = type
    setSingleLine()
    setTextColor(ink)
    setHintTextColor(0xff9296a1.toInt())
    background = box(raised, 14, outline)
    pad(16, 11)
    filters = arrayOf(InputFilter.LengthFilter(max))
    minimumHeight = dp(50)
    imeOptions = EditorInfo.IME_ACTION_NEXT or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
}

fun Context.scroll(body: View) = ScrollView(this).apply {
    isVerticalScrollBarEnabled = false
    isFillViewport = true
    addView(body, ViewGroup.LayoutParams(MATCH, WRAP))
}

fun Context.horizontal(body: View) = HorizontalScrollView(this).apply {
    isHorizontalScrollBarEnabled = false
    overScrollMode = View.OVER_SCROLL_NEVER
    addView(body, ViewGroup.LayoutParams(WRAP, MATCH))
}

fun Context.notice(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
fun Context.inputManager() = getSystemService(InputMethodManager::class.java)!!

class Sheet(val host: Activity, title: String) : Dialog(host) {
    val content = host.column()
    init {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val surface = host.column().apply {
            background = host.box(panel, 24)
            pad(20, 18)
            val header = put(host.row())
            header.put(host.label(title, 22, ink, true).oneLine(), 0, WRAP, 1f)
            header.put(host.icon(Icon.CLOSE, "Закрыть", muted) { dismiss() }, 42, 42)
            put(content, top = 10)
        }
        setContentView(host.scroll(surface).apply { isFillViewport = false; pad(10) })
        window?.setBackgroundDrawable(Color.TRANSPARENT.toDrawable())
        window?.setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
        setCanceledOnTouchOutside(true)
    }

    override fun show() {
        super.show()
        window?.setLayout(minOf(host.dp(560), host.resources.displayMetrics.widthPixels), WRAP)
    }
}
