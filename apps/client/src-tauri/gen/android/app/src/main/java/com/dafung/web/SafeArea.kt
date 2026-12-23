package com.dafung.web

import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.Display
import android.view.MotionEvent
import android.view.Surface
import android.view.View
import android.view.ViewTreeObserver
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.annotation.Keep
import androidx.core.view.OneShotPreDrawListener
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

/** 以窗口左上角为原点，向页面提供同一次测量的安全区和 WebView 边界（物理像素）。 */
internal class SafeArea(private val webView: WebView, private val activity: ComponentActivity) {
  // JS 接口在 WebView 的桥接线程读取，所有窗口测量和通知都在主线程完成。
  @Volatile private var bounds: String? = null
  private var geometry: Geometry? = null
  private var displayed: Geometry? = null
  val frame = ResizeFrame(webView, ::publish, ::applicationDisplay)
  private val resumeCover = ColorDrawable(activity.getColor(R.color.launch_background))
  private var stopped = false
  private var immersive = false
  private var generation = 0
  private var waitingForFrame = false
  private var committedAt = 0L
  private var firstTouch = false
  private var activeDown: MotionEvent? = null

  @Keep
  @JavascriptInterface
  fun current(): String? = bounds

  @Keep
  @JavascriptInterface
  fun setMatchImmersive(active: Boolean) {
    webView.post {
      if (immersive == active) return@post
      immersive = active
      applySystemBars()
    }
  }

  private fun applySystemBars() {
    val controller = WindowCompat.getInsetsController(activity.window, webView)
    val bars = Type.statusBars() or Type.navigationBars()
    if (immersive) {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(bars)
    } else {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
      controller.show(bars)
    }
    webView.requestApplyInsets()
  }

  // 发布包不转发 WebView console。页面只写同一次窗口测量和投影，不记录输入内容。
  @Keep
  @JavascriptInterface
  fun record(snapshot: String) {
    Log.i("DafungSafeArea", snapshot)
  }

  // 页面排版已提交。可绘制回调只保证下次绘制包含本次更新，继续等实际提交。
  @Keep
  @JavascriptInterface
  fun projected(generation: Int) {
    webView.post {
      if (!waitingForFrame || generation != this.generation) return@post
      Log.i("DafungFrame", "generation=$generation projected=${SystemClock.uptimeMillis()}")
      webView.postVisualStateCallback(generation.toLong(), object : WebView.VisualStateCallback() {
        override fun onComplete(requestId: Long) {
          if (generation != this@SafeArea.generation) return
          // 下一次绘制已包含本代完整排版。撤下旧图后，等这一帧真正提交再接收触摸。
          // 提交前又换窗时还要用上次完整图，此处只移出绘制。
          frame.reveal()
          if (webView.foreground === resumeCover) webView.foreground = null
          val observer = webView.viewTreeObserver
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && webView.isHardwareAccelerated) {
            observer.registerFrameCommitCallback { commit(generation, "swap") }
          } else {
            // API 24–28 和软件绘制没有帧提交回调。等本次 draw 离开主线程调用栈。
            observer.addOnDrawListener(object : ViewTreeObserver.OnDrawListener {
              override fun onDraw() {
                webView.post {
                  if (observer.isAlive) observer.removeOnDrawListener(this)
                  commit(generation, "draw")
                }
              }
            })
          }
          webView.invalidate()
        }
      })
      webView.invalidate()
    }
  }

  private fun commit(id: Int, stage: String) {
    if (!waitingForFrame || id != generation) return
    committedAt = SystemClock.uptimeMillis()
    frame.release()
    displayed = geometry
    waitingForFrame = false
    firstTouch = true
    Log.i("DafungFrame", "generation=$id $stage=$committedAt")
  }

  private fun beginFrame() {
    generation++
    waitingForFrame = true
    // 已经交给 WebView 的手势也不能在新坐标松开或触发长按。
    val down = activeDown ?: return
    activeDown = null
    down.action = MotionEvent.ACTION_CANCEL
    webView.onTouchEvent(down)
    down.recycle()
  }

  private fun interceptTouch(event: MotionEvent): Boolean {
    // 主线程可能在新帧提交之后才收到旧画面上的按下。整串手势用同一时基的 downTime。
    val stale = waitingForFrame || event.downTime < committedAt
    if (event.actionMasked == MotionEvent.ACTION_DOWN && stale) {
      Log.i("DafungFrame", "generation=$generation rejectedDown=${event.downTime}")
    }
    if (stale) return true
    if (event.actionMasked != MotionEvent.ACTION_DOWN && activeDown == null) return true
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        if (firstTouch) {
          Log.i("DafungFrame", "generation=$generation firstDown=${event.downTime}")
          firstTouch = false
        }
        activeDown = MotionEvent.obtain(event)
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        activeDown?.recycle()
        activeDown = null
      }
    }
    return false
  }

  @Keep
  @JavascriptInterface
  fun remeasure(width: Int, height: Int, density: Double) {
    webView.post {
      // 页面确认 DPR 到达后才请求。跨线程期间已换窗或重新布局，旧测量随之失效。
      if (!webView.isAttachedToWindow || !webView.isLaidOut ||
        webView.width != width || webView.height != height || width <= 1 || height == 0 ||
        webView.resources.displayMetrics.density.toDouble() != density
      ) return@post
      // WebView 124 只在 onSizeChanged 时按当前密度重算布局。普通 requestLayout
      // 不改变尺寸。主线程内同步收回并还原一个物理像素，不经过 layout 监听或中间帧。
      val right = webView.right
      webView.right = right - 1
      webView.right = right
    }
  }

  fun attach() {
    webView.addJavascriptInterface(this, "DafungSafeArea")
    webView.setOnTouchListener { _, event -> interceptTouch(event) }
    activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
      override fun onStart(owner: LifecycleOwner) {
        if (stopped) {
          stopped = false
          publish()
        }
        OneShotPreDrawListener.add(webView) { if (!waitingForFrame) displayed = geometry }
      }

      override fun onResume(owner: LifecycleOwner) {
        if (immersive) applySystemBars()
      }

      override fun onStop(owner: LifecycleOwner) {
        // 同尺寸热返也可能复用旧局面。保持 WebView 可绘制，用原生底色盖到新一帧就绪。
        stopped = true
        beginFrame()
        displayed = null
        frame.release()
        webView.foreground = resumeCover
      }
    })
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, _ ->
      publish()
      // 系统栏和输入法统一交给页面布局，WebView 不再单独缩小可视区。
      WindowInsetsCompat.CONSUMED
    }
  }

  private class Geometry(
    val system: String,
    val root: Rect,
    val view: Rect,
    val imeBottom: Int,
    insets: WindowInsetsCompat,
    immersive: Boolean,
  ) {
    // 与页面相同的可操作矩形，此处保留相对 WebView 的物理像素。
    val content: Rect

    init {
      val visible = insets.getInsets(Type.systemBars() or Type.displayCutout() or Type.ime())
      val gestures = insets.getInsets(Type.systemGestures())
      val tappable = insets.getInsets(Type.tappableElement())
      val navigationHidden = !insets.isVisible(Type.navigationBars())
      // 与页面 touchMargin 同步，隐藏三键后的占位不再压缩换窗图。
      fun edge(covered: Int, gesture: Int, keys: Int) =
        if (immersive && navigationHidden && keys > 0 && keys == gesture) covered else maxOf(covered, gesture)
      val top = if (immersive) visible.top else maxOf(visible.top, gestures.top)
      content = Rect(
        maxOf(view.left, root.left + edge(visible.left, gestures.left, tappable.left)) - view.left,
        maxOf(view.top, root.top + top) - view.top,
        minOf(view.right, root.right - edge(visible.right, gestures.right, tappable.right)) - view.left,
        minOf(view.bottom, root.bottom - edge(visible.bottom, gestures.bottom, tappable.bottom)) - view.top,
      )
    }

    fun needsFrame(previous: Geometry): Boolean {
      // MainActivity 在 Android 11 起使用 adjustNothing，旧系统的 adjustResize 才会移动下沿。
      val shift = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) 0 else previous.imeBottom - imeBottom
      fun changed(before: Rect, after: Rect) =
        before.left != after.left || before.right != after.right || before.top != after.top ||
          after.bottom - before.bottom !in minOf(0, shift)..maxOf(0, shift)
      return system != previous.system || changed(previous.root, root) || changed(previous.view, view)
    }
  }

  private fun publish() {
    if (stopped) return
    if (frame.width == 0 || frame.height == 0) return // 首次布局前，等布局回调测量。
    // 父视图可能已裁剪发给子视图的边界，所有遮挡统一相对根窗口测量。
    val insets = ViewCompat.getRootWindowInsets(webView)
    if (insets == null) {
      // 初次挂载或重新附着时，布局可能先于系统分发边界。
      webView.requestApplyInsets()
      return
    }
    val cutout = insets.displayCutout
    val rects = JSONArray()
    if (cutout != null) {
      for (r in cutout.boundingRects) rects.put(rect(r.left, r.top, r.right, r.bottom))
    }
    val fontScale = webView.resources.configuration.fontScale
    val measurement = JSONObject()
      .put("display", displayBounds())
      .put("immersive", immersive)
      .put("density", webView.resources.displayMetrics.density.toDouble())
      .put("fontScale", fontScale.toDouble())
      .put("status", insets.source(Type.statusBars()))
      .put("navigation", insets.source(Type.navigationBars()))
      .put("caption", insets.source(Type.captionBar()))
      .put("gestures", insets.source(Type.systemGestures()))
      .put("tappable", insets.source(Type.tappableElement()))
      .put("cutout", insets.source(Type.displayCutout())
        .put("rects", rects)
        .put("waterfallLeft", if (cutout == null) 0 else cutout.waterfallInsets.left))
    val current = Geometry(
      measurement.toString(),
      boundsOf(webView.rootView),
      boundsOf(frame),
      insets.getInsets(Type.ime()).bottom,
      insets,
      immersive,
    )
    val previous = geometry
    if (previous != null && current.needsFrame(previous)) {
      beginFrame()
      val last = displayed
      if (last != null && webView.isShown) frame.hold(last.content, generation)
    }
    frame.fit(current.content)
    val zoom = (fontScale * 100).roundToInt()
    if (webView.settings.textZoom != zoom) webView.settings.textZoom = zoom
    geometry = current
    val next = measurement
      .put("root", current.root.toJson())
      .put("view", current.view.toJson())
      .put("ime", insets.source(Type.ime()))
      .put("generation", generation)
      .toString()
    if (next == bounds) return
    bounds = next
    if (!waitingForFrame) OneShotPreDrawListener.add(webView) {
      if (!waitingForFrame) displayed = geometry
    }
    webView.invalidate()
    webView.evaluateJavascript("window.dispatchEvent(new Event('dafung-safe-area'))", null)
  }

  private fun applicationDisplay(): Display {
    val manager = checkNotNull(activity.applicationContext.getSystemService(DisplayManager::class.java))
    return checkNotNull(manager.getDisplay(checkNotNull(webView.display).displayId))
  }

  // 全屏 Activity 也可能被系统限制在横向小窗。按所在屏幕的自然宽高和实际旋转取方向。
  private fun displayBounds(): JSONObject {
    val display = applicationDisplay()
    val rotation = display.rotation
    val turned = rotation == Surface.ROTATION_90 || rotation == Surface.ROTATION_270
    val mode = display.mode
    return JSONObject()
      .put("width", if (turned) mode.physicalHeight else mode.physicalWidth)
      .put("height", if (turned) mode.physicalWidth else mode.physicalHeight)
      .put("rotation", rotation)
      .put("multiWindow", activity.isInMultiWindowMode)
  }

  private fun boundsOf(view: View): Rect {
    val (x, y) = IntArray(2).also { view.getLocationInWindow(it) }
    return Rect(x, y, x + view.width, y + view.height)
  }

  private fun Rect.toJson() = rect(left, top, right, bottom)

  private fun WindowInsetsCompat.source(type: Int): JSONObject {
    val edges = getInsets(type)
    return rect(edges.left, edges.top, edges.right, edges.bottom).put("visible", isVisible(type))
  }

  private fun rect(left: Int, top: Int, right: Int, bottom: Int) = JSONObject()
    .put("left", left).put("top", top).put("right", right).put("bottom", bottom)
}
