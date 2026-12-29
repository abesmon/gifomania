package io.github.abesmon.gifomania

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Point
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.core.view.isEmpty
import androidx.core.view.isVisible
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.recyclerview.widget.StaggeredGridLayoutManager
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

class ScopeBar(private val context: Context, private val compact: Boolean, private val changed: (String) -> Unit) {
    private val row = context.row().apply { pad(if (compact) 9 else 16, 0) }
    val view = context.horizontal(row)
    private var model: Triple<List<Folder>, String, Boolean>? = null

    fun render(folders: List<Folder>, scope: String, suggested: Boolean = false) {
        val key = Triple(folders, scope, suggested)
        if (key == model) return
        model = key
        row.removeAllViews()
        fun chip(id: String, name: String, icon: Icon, color: Int) {
            val active = scope == id
            val button = context.row().apply {
                isSelected = active
                contentDescription = name
                clickableBox(if (active) limeBg else panel, 30, if (active) 0xff48552e.toInt() else outline) {
                    changed(id)
                }
                pad(if (compact) 11 else 13, 1)
                put(Glyph(context, icon, if (active) lime else color, if (compact) 15 else 16), 17, 19)
                put(context.label(name, if (compact) 13 else 14, if (active) lime else ink, true).oneLine().apply {
                    maxWidth = context.dp(180)
                }, WRAP, WRAP, start = 6)
            }
            row.put(button, WRAP, if (compact) 34 else 39, start = if (row.isEmpty()) 0 else 7)
            if (active) button.post {
                if (button.parent !== row) return@post
                if (button.left < view.scrollX || button.right + context.dp(12) > view.scrollX + view.width) {
                    view.scrollTo((button.left - context.dp(14)).coerceAtLeast(0), 0)
                }
            }
        }
        if (suggested) chip(Selection.CONTEXT, "По тексту", Icon.SPARK, violet)
        chip(Selection.ALL, "Все", Icon.GRID, muted)
        chip(Selection.FAVORITES, "Избранное", Icon.HEART, coral)
        folders.forEach { chip(it.id, it.name, Icon.FOLDER, it.tint) }
    }
}

private class Tile(context: Context, private val compact: Boolean) : FrameLayout(context) {
    val photo = layer(ImageView(context))
    val type = layer(context.label("", if (compact) 9 else 11, ink, true).apply {
        background = context.box(0xc4101113.toInt(), 6)
        pad(5, 2)
    }, WRAP, WRAP, Gravity.START or Gravity.BOTTOM, if (compact) 5 else 8)
    val heart = layer(Glyph(context, Icon.LIKED, coral, 16).apply {
        background = context.box(0xbb101113.toInt(), 10)
    }, 29, 29, Gravity.END or Gravity.TOP, 8)
    val suggested = layer(Glyph(context, Icon.SPARK, bg, 14).apply {
        background = context.box(lime, 8)
    }, 22, 22, Gravity.END or Gravity.BOTTOM, 5)
    val failure = layer(Glyph(context, Icon.IMAGE, muted, 26), 42, 42)
    val pending = layer(context.label("Загрузка…", 12, ink, true).apply {
        gravity = Gravity.CENTER
        background = context.box(0xce101113.toInt(), 8)
        pad(10, 6)
    }, WRAP, WRAP)
    var ratio = 1f

    init {
        clipToOutline = true
        background = context.box(raised, if (compact) 10 else 16)
        isFocusable = true
        foreground = android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(0x38ffffff), null, context.box(ink, if (compact) 10 else 16)
        )
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val width = MeasureSpec.getSize(widthSpec)
        val height = if (compact) (width * 0.91f).roundToInt().coerceIn(context.dp(72), context.dp(125))
            else (width / ratio.coerceIn(.66f, 1.75f)).roundToInt()
        super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    }

    override fun getAccessibilityClassName() = "android.widget.Button"
}

private class FileShadow(view: View) : View.DragShadowBuilder(view) {
    private val factor = minOf(1f, view.context.dp(128).toFloat() / maxOf(view.width, view.height))
    override fun onProvideShadowMetrics(size: Point, touch: Point) {
        size.set((view.width * factor).toInt(), (view.height * factor).toInt())
        touch.set(size.x / 2, size.y * 3 / 4)
    }
    override fun onDrawShadow(canvas: Canvas) {
        canvas.scale(factor, factor)
        super.onDrawShadow(canvas)
    }
}

class Gallery(
    private val context: Context, private val scope: CoroutineScope, private val compact: Boolean,
    private val hold: ((Reaction) -> Unit)? = null, private val choose: (Reaction) -> Unit
) {
    private var items: List<Reaction> = emptyList()
    private var account: Account? = null
    private var highlighted = emptySet<String>()
    private val adapter = Tiles()
    private val gap = context.dp(if (compact) 3 else 5)
    private fun columns(width: Int) = if (compact) (width / context.dp(98)).coerceIn(3, 9)
        else (width / context.dp(180)).coerceIn(2, 6)

    val view = RecyclerView(context).apply {
        val count = columns(resources.displayMetrics.widthPixels)
        layoutManager = if (compact) GridLayoutManager(context, count)
            else StaggeredGridLayoutManager(count, StaggeredGridLayoutManager.VERTICAL)
        itemAnimator = null
        val side = context.dp(if (compact) 6 else 11)
        setPadding(side, 0, side, context.dp(if (compact) 6 else 18))
        clipToPadding = false
        adapter = this@Gallery.adapter
        addOnLayoutChangeListener { _, l, _, r, _, oldL, _, oldR, _ ->
            if (r - l == oldR - oldL) return@addOnLayoutChangeListener
            val next = columns(r - l)
            when (val layout = layoutManager) {
                is GridLayoutManager -> if (layout.spanCount != next) layout.spanCount = next
                is StaggeredGridLayoutManager -> if (layout.spanCount != next) layout.spanCount = next
            }
        }
    }

    fun firstVisible(): Int {
        val layout = view.layoutManager as? StaggeredGridLayoutManager ?: return 0
        return layout.findFirstVisibleItemPositions(null).filter { it >= 0 }.minOrNull() ?: 0
    }

    @SuppressLint("NotifyDataSetChanged")
    fun submit(list: List<Reaction>, resetScroll: Boolean, recommended: Set<String> = emptySet()) {
        val owner = view.context.library.state.value.account
        if (account !== owner || list != items || recommended != highlighted) {
            highlighted = recommended
            account = owner
            items = list
            adapter.notifyDataSetChanged()
        }
        if (resetScroll) view.scrollToPosition(0)
    }

    private inner class Tiles : RecyclerView.Adapter<Cell>() {
        override fun getItemCount() = items.size
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Cell {
            val tile = Tile(parent.context, compact)
            val layout = parent.let { (it as RecyclerView).layoutManager!!.generateDefaultLayoutParams() }
            layout.width = MATCH
            layout.height = WRAP
            layout.setMargins(gap, gap, gap, gap)
            tile.layoutParams = layout
            return Cell(tile)
        }
        override fun onBindViewHolder(holder: Cell, position: Int) = holder.bind(items[position])
        override fun onViewRecycled(holder: Cell) = holder.clear()
    }

    private inner class Cell(val tile: Tile) : RecyclerView.ViewHolder(tile) {
        private var ready: Outgoing? = null
        private var thumbnail: Job? = null
        private var prefetch: Job? = null
        private var drag: Job? = null
        fun clear() {
            thumbnail?.cancel()
            prefetch?.cancel()
            ready = null
            drag?.cancel()
            tile.photo.setImageDrawable(null)
            tile.pending.isVisible = false
            tile.failure.isVisible = false
        }

        fun bind(item: Reaction) {
            clear()
            val media = tile.context.library.media ?: return
            tile.ratio = item.width.toFloat() / item.height
            tile.requestLayout()
            tile.suggested.isVisible = item.id in highlighted
            tile.contentDescription = item.title + ", " + item.category + if (tile.suggested.isVisible) ", по тексту" else ""
            tile.photo.scaleType = if (item.kind == "sticker" || item.kind == "meme")
                ImageView.ScaleType.FIT_CENTER else ImageView.ScaleType.CENTER_CROP
            tile.photo.pad(if (item.kind == "sticker") if (compact) 4 else 10 else 0)
            tile.heart.isVisible = !compact && item.favorite
            tile.type.isVisible = item.duration > 0
            tile.type.text = if (item.mime == "image/gif") "GIF" else "▶"
            tile.setOnClickListener { choose(item) }
            if (!compact) enableDragging(item, media)
            else if (hold != null) tile.setOnLongClickListener { hold.invoke(item); true }
            thumbnail = scope.launch {
                try {
                    tile.photo.setImageBitmap(media.thumbnail(item))
                } catch (error: Exception) {
                    if (error !is CancellationException) tile.failure.isVisible = true
                }
            }
        }

        @SuppressLint("ClickableViewAccessibility")
        private fun enableDragging(item: Reaction, media: MediaCache) {
            // Head start on a long press without downloading originals during ordinary scrolls.
            tile.setOnTouchListener { _, event ->
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> {
                        prefetch?.cancel()
                        prefetch = scope.launch {
                            delay(125)
                            ready = runCatching { media.prepare(item) }.getOrNull()
                        }
                    }
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                        if (drag?.isActive != true) prefetch?.cancel()
                        ready = null
                    }
                }
                false
            }
            tile.setOnLongClickListener {
                tile.parent?.requestDisallowInterceptTouchEvent(true)
                drag = scope.launch {
                    tile.pending.isVisible = true
                    try {
                        val file = ready ?: media.prepare(item)
                        tile.pending.isVisible = false
                        if (!tile.isAttachedToWindow || !tile.isPressed) {
                            tile.context.notice("Файл готов. Зажмите карточку для переноса.")
                            return@launch
                        }
                        val flags = View.DRAG_FLAG_GLOBAL or View.DRAG_FLAG_GLOBAL_URI_READ
                        if (!tile.startDragAndDrop(file.clip, FileShadow(tile), null, flags)) {
                            tile.context.notice("Не получилось начать перенос. Откройте файл и нажмите «Поделиться».")
                        }
                    } catch (error: Exception) {
                        if (error !is CancellationException) tile.context.notice(error.readable())
                    } finally {
                        tile.pending.isVisible = false
                    }
                }
                true
            }
        }
    }
}
