package com.dafung.web

import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Point
import android.graphics.Rect
import android.graphics.RectF
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.webkit.WebView
import android.widget.FrameLayout

/** WebView 贴满此容器。容器先取得新尺寸，子视图仍能按旧尺寸画出整幅局面。 */
internal class ResizeFrame(
  val webView: WebView,
  private val measureWindow: () -> Unit,
  private val applicationDisplay: () -> Display,
) : FrameLayout(webView.context) {
  private var preview: Bitmap? = null
  private var showing = false
  private val source = RectF()
  private val content = Rect()
  private val target = Rect()
  private val fitted = Rect()
  private val screen = Point()
  private val origin = IntArray(2)
  private var generation = 0
  private val transform = Matrix()
  private val filter = Paint(Paint.FILTER_BITMAP_FLAG)

  init {
    addView(webView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    if (changed) measureWindow()
    super.onLayout(changed, left, top, right, bottom)
  }

  override fun dispatchConfigurationChanged(newConfig: Configuration) {
    // 密度变化也可能不改物理宽高。要在 WebView 收到新配置前保留原比例。
    measureWindow()
    super.dispatchConfigurationChanged(newConfig)
  }

  fun hold(content: Rect, generation: Int) {
    showing = true
    this.generation = generation
    fitted.setEmpty()
    // 连续变化只画一次。此时系统可能已换掉旧窗口的 Surface，直接画旧尺寸的 WebView。
    if (preview != null) return
    val start = SystemClock.uptimeMillis()
    val bitmap = Bitmap.createBitmap(webView.width, webView.height, Bitmap.Config.ARGB_8888)
    bitmap.density = Bitmap.DENSITY_NONE
    val canvas = Canvas(bitmap)
    canvas.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
    webView.draw(canvas)
    preview = bitmap
    source.set(content)
    val elapsed = SystemClock.uptimeMillis() - start
    Log.i("DafungFrame", "generation=$generation hold=${bitmap.width}x${bitmap.height} captureMs=$elapsed")
  }

  fun fit(content: Rect) {
    if (!showing) return
    this.content.set(content)
    invalidate()
  }

  // 连改密度和尺寸时，Activity 可能还按上一块大窗口布局，屏幕已缩小。
  // 只用系统当前的显示范围约束暂存图，页面排版和命中仍以实际窗口为准。
  @Suppress("DEPRECATION")
  private fun fitVisibleArea() {
    applicationDisplay().getRealSize(screen)
    getLocationOnScreen(origin)
    target.set(
      content.left + maxOf(0, -origin[0]),
      content.top + maxOf(0, -origin[1]),
      content.right - maxOf(0, origin[0] + width - screen.x),
      content.bottom - maxOf(0, origin[1] + height - screen.y),
    )
    if (fitted == target) return
    fitted.set(target)
    transform.setRectToRect(source, RectF(target), Matrix.ScaleToFit.CENTER)
    Log.i("DafungFrame", "generation=$generation display=${screen.x}x${screen.y} " +
      "window=${width}x${height} fit=${target.toShortString()} at=${SystemClock.uptimeMillis()}")
  }

  override fun dispatchDraw(canvas: Canvas) {
    // 让 WebView 继续绘制，才能收到本轮可绘制回调。暂存图没有独立触摸或无障碍节点。
    super.dispatchDraw(canvas)
    if (!showing) return
    fitVisibleArea()
    canvas.drawColor(context.getColor(R.color.launch_background))
    canvas.drawBitmap(checkNotNull(preview), transform, filter)
  }

  fun reveal() {
    if (!showing) return
    showing = false
    invalidate()
  }

  fun release() {
    reveal()
    preview = null
  }
}
