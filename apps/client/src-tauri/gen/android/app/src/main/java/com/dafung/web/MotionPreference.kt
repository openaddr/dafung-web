package com.dafung.web

import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.annotation.Keep
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/** WebView 的媒体查询可能停在启动时的值。原生通知只促使页面重读，不缓存上次倍率。 */
internal class MotionPreference(
  private val webView: WebView,
  private val activity: ComponentActivity,
) : DefaultLifecycleObserver {
  private val resolver = activity.contentResolver
  private val setting = Settings.Global.ANIMATOR_DURATION_SCALE
  private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
    override fun onChange(selfChange: Boolean) = publish()
  }

  fun attach() {
    webView.addJavascriptInterface(this, "DafungMotion")
    activity.lifecycle.addObserver(this)
  }

  override fun onStart(owner: LifecycleOwner) {
    resolver.registerContentObserver(Settings.Global.getUriFor(setting), false, observer)
  }

  override fun onResume(owner: LifecycleOwner) = publish()

  override fun onStop(owner: LifecycleOwner) {
    resolver.unregisterContentObserver(observer)
  }

  private fun publish() {
    webView.evaluateJavascript("window.dispatchEvent(new Event('dafung-motion'))", null)
  }

  @Keep
  @JavascriptInterface
  fun current(media: Boolean): String {
    // 系统未写过该设置时，Android 规定动画时长倍率为 1。
    val raw = Settings.Global.getString(resolver, setting)
    val scale = if (raw == null) 1f else raw.toFloat()
    val reduced = scale == 0f
    Log.i("DafungMotion", "animator=$scale media=$media reduced=$reduced")
    // 保留系统未写入与显式 1 倍的区别，诊断与页面共用本次读取。
    return raw ?: "unset"
  }
}
