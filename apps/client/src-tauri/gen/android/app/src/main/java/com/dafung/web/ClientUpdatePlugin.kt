package com.dafung.web

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import androidx.lifecycle.lifecycleScope
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@InvokeArg
class DownloadArgs {
  lateinit var version: String
  var bytes: Long = 0
  lateinit var progress: Channel
}

@TauriPlugin
class ClientUpdatePlugin(activity: Activity) : Plugin(activity) {
  private val host = activity as AppCompatActivity
  private val url = URL(BuildConfig.UPDATE_URL)
  private val directory = File(host.cacheDir, "updates")
  private val apk = File(directory, "update.apk")
  private var transfer: Job? = null
  private var prepared: ApkRelease? = null

  private fun Invoke.report(action: String, e: Exception) {
    val reason = when (e) {
      is UnknownHostException, is ConnectException -> "无法连接公服，请检查网络"
      is SocketTimeoutException -> "连接超时，请重试"
      is ActivityNotFoundException -> "系统无法打开安装程序或授权设置"
      else -> e.message ?: e.toString()
    }
    reject("$action，$reason", e)
  }

  @Command
  fun check(invoke: Invoke) {
    host.lifecycleScope.launch {
      try {
        val release = withContext(Dispatchers.IO) {
          ApkRelease.request(url, "HEAD") { release, _ -> release }
        }
        invoke.resolve(JSObject().apply {
          put("version", release.version)
          put("bytes", release.bytes)
          put("newer", release.newerThan(BuildConfig.VERSION_NAME))
        })
      } catch (e: Exception) {
        invoke.report("检查更新失败", e)
      }
    }
  }

  @Command
  fun download(invoke: Invoke) {
    if (transfer?.isCompleted == false) {
      invoke.reject("上一次下载还未结束，请稍后重试")
      return
    }
    val args = invoke.parseArgs(DownloadArgs::class.java)
    prepared = null
    transfer = host.lifecycleScope.launch {
      try {
        val expected = ApkRelease(args.version, args.bytes)
        check(expected.newerThan(BuildConfig.VERSION_NAME)) { "只能安装更新的版本" }
        withContext(Dispatchers.IO) {
          val pending = File(host.cacheDir, "pending-update.apk")
          try {
            var lastPercent = 0
            expected.downloadTo(url, pending) { percent ->
              // 每次读完数据就响应取消，只有百分比变化才跨 WebView 传递进度。
              ensureActive()
              if (percent > lastPercent) {
                args.progress.sendObject(percent)
                lastPercent = percent
              }
            }
            ensureActive()
            verifyApk(pending, expected)
            ensureActive()
            check(directory.isDirectory || directory.mkdir()) { "无法创建更新目录" }
            check(pending.renameTo(apk)) { "无法保存安装包" }
          } finally {
            check(!pending.exists() || pending.delete()) { "无法清理未完成的下载" }
          }
        }
        prepared = expected
        invoke.resolve()
      } catch (e: Exception) {
        invoke.report("下载更新失败", e)
      }
    }
  }

  @Command
  fun cancel(invoke: Invoke) {
    transfer?.cancel()
    invoke.resolve()
  }

  @Suppress("DEPRECATION")
  private fun verifyApk(file: File, expected: ApkRelease) {
    val pm = host.packageManager
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      PackageManager.GET_SIGNING_CERTIFICATES
    } else {
      PackageManager.GET_SIGNATURES
    }
    val candidate = pm.getPackageArchiveInfo(file.path, flags) ?: error("安装包损坏")
    check(candidate.packageName == host.packageName) { "安装包与本应用不匹配" }
    check(candidate.versionName == expected.version &&
      PackageInfoCompat.getLongVersionCode(candidate) > BuildConfig.VERSION_CODE) {
      "安装包版本不匹配"
    }

    // 正式包由同一个发布证书签名，拒绝无签名、多签和替换签名。
    fun signer(info: PackageInfo) = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.signingInfo?.apkContentsSigners
    } else {
      info.signatures
    })?.singleOrNull() ?: error("无法确认安装包签名")
    check(signer(candidate) == signer(pm.getPackageInfo(host.packageName, flags))) {
      "安装包签名与本机版本不符"
    }
  }

  @Command
  fun install(invoke: Invoke) = openInstaller(invoke, false)

  @ActivityCallback
  fun afterSettings(invoke: Invoke, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
    // 设置页的返回码不能证明已获准，每次都重新读取系统授权。
    openInstaller(invoke, true)
  }

  private fun openInstaller(invoke: Invoke, fromSettings: Boolean) {
    try {
      val release = checkNotNull(prepared) { "请先下载更新" }
      check(apk.isFile && apk.length() == release.bytes) { "安装包已失效，请重新检查更新" }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        !host.packageManager.canRequestPackageInstalls()) {
        check(!fromSettings) { "未允许群雄逐鹿安装应用，可点「继续安装」重新授权" }
        val settings = Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:${host.packageName}"),
        )
        startActivityForResult(invoke, settings, "afterSettings")
        return
      }
      val uri = FileProvider.getUriForFile(host, "${host.packageName}.fileprovider", apk)
      host.startActivity(Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, ApkRelease.MIME)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      })
      invoke.resolve()
    } catch (e: Exception) {
      invoke.report("无法开始安装", e)
    }
  }
}
