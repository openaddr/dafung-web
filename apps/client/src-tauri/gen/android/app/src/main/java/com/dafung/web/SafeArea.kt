package com.dafung.web

import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.annotation.Keep
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject

/** 以窗口左上角为原点，向页面提供同一次测量的安全区和 WebView 边界（物理像素）。 */
internal class SafeArea(private val webView: WebView) {
  // JS 接口在 WebView 的桥接线程读取，所有窗口测量和通知都在主线程完成。
  @Volatile private var bounds: String? = null

  @Keep
  @JavascriptInterface
  fun current(): String? = bounds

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
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
      publish(insets)
      // 系统栏和输入法统一交给页面布局，WebView 不再单独缩小可视区。
      WindowInsetsCompat.CONSUMED
    }
    webView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      // 首次挂载或重新附着时，布局可能先于系统分发边界。
      val insets = ViewCompat.getRootWindowInsets(webView)
      if (insets == null) webView.requestApplyInsets() else publish(insets)
    }
  }

  private fun publish(insets: WindowInsetsCompat) {
    if (webView.width == 0 || webView.height == 0) return // 首次布局前，等布局回调测量。
    val occupied = insets.getInsets(
      WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
        WindowInsetsCompat.Type.ime(),
    )
    val window = webView.rootView
    val (x, y) = IntArray(2).also { webView.getLocationInWindow(it) }
    val next = JSONObject()
      .put("density", webView.resources.displayMetrics.density.toDouble())
      .put(
        "safe",
        rect(occupied.left, occupied.top, window.width - occupied.right, window.height - occupied.bottom),
      )
      .put("view", rect(x, y, x + webView.width, y + webView.height))
      .toString()
    if (next == bounds) return
    bounds = next
    webView.invalidate()
    webView.evaluateJavascript("window.dispatchEvent(new Event('dafung-safe-area'))", null)
  }

  private fun rect(left: Int, top: Int, right: Int, bottom: Int) = JSONObject()
    .put("left", left).put("top", top).put("right", right).put("bottom", bottom)
}
