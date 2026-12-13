package com.dafung.web

import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // 各屏边缘均为玄墨底，系统图标保持浅色。
    val transparent = SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(statusBarStyle = transparent, navigationBarStyle = transparent)
    super.onCreate(savedInstanceState)
    // 由屏根让出输入法占用的高度。旧版系统须启用 resize 才能取得键盘边界。
    @Suppress("DEPRECATION")
    window.setSoftInputMode(
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
      else WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE,
    )
    // 透明三键导航保留游戏背景。
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    // 前台保屏:对局长等待(bot 回合/观战)不随系统超时熄屏;窗口不可见时该 flag 自动失效
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    SafeArea(webView).attach()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    window.decorView.requestApplyInsets()
  }

  override fun onResume() {
    super.onResume()
    window.decorView.requestApplyInsets()
  }
}
