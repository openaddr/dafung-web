package com.dafung.web

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.util.Log
import android.view.PixelCopy
import android.view.ViewTreeObserver
import android.view.Window
import android.webkit.WebView
import android.widget.ImageView
import android.widget.Toast

/** WebView 换尺寸时会先用新窗口裁剪旧画面。把上次完整提交暂放在不接收事件的覆盖层里。 */
internal class ResizeFrame(
  private val webView: WebView,
  private val window: Window,
  private val source: Rect,
  private val content: Rect,
) : ViewTreeObserver.OnPreDrawListener {
  private val frame = ImageView(webView.context).apply { scaleType = ImageView.ScaleType.MATRIX }
  private val observer = webView.viewTreeObserver
  private var requested = false
  private var removed = false

  init {
    observer.addOnPreDrawListener(this)
  }

  // 确保窗口已持有 Surface，取走旧缓冲之前不提交裁切帧。取图后照常绘制，
  // 让 WebView 能在覆盖层下完成新一轮排版和可绘制回调。
  override fun onPreDraw(): Boolean {
    if (requested) return false
    requested = true
    val bitmap = Bitmap.createBitmap(source.width(), source.height(), Bitmap.Config.ARGB_8888)
    bitmap.density = Bitmap.DENSITY_NONE
    fun show() {
      observer.removeOnPreDrawListener(this)
      frame.setBackgroundColor(bitmap.getPixel(0, 0))
      frame.setImageBitmap(bitmap)
      webView.overlay.add(frame)
    }

    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      // Android 7 没有窗口级 PixelCopy。
      webView.draw(Canvas(bitmap))
      show()
      return true
    }
    try {
      PixelCopy.request(window, Rect(source), bitmap, { status ->
        if (removed) return@request
        if (status == PixelCopy.SUCCESS) show() else failed("PixelCopy=$status")
        webView.invalidate()
      }, webView.handler)
    } catch (error: IllegalArgumentException) {
      // 换窗时旧 Surface 可能已销毁。立即撤回预绘阻塞，新帧仍按正常流程提交。
      failed("窗口 Surface 不可用", error)
      return true
    }
    return false
  }

  private fun failed(reason: String, error: Throwable? = null) {
    remove()
    Log.e("DafungFrame", reason, error)
    Toast.makeText(webView.context, "切换窗口时无法保留上一帧", Toast.LENGTH_SHORT).show()
  }

  fun fit(target: Rect) {
    frame.layout(0, 0, webView.width, webView.height)
    frame.imageMatrix = Matrix().apply {
      setRectToRect(RectF(content), RectF(target), Matrix.ScaleToFit.CENTER)
    }
  }

  fun remove() {
    removed = true
    if (observer.isAlive) observer.removeOnPreDrawListener(this)
    webView.overlay.remove(frame)
    frame.setImageDrawable(null)
  }
}
