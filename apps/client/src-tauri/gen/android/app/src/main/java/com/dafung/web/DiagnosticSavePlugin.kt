package com.dafung.web

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import androidx.activity.result.ActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@InvokeArg
class DiagnosticSaveArgs {
  lateinit var fileName: String
  lateinit var content: String
}

@TauriPlugin
class DiagnosticSavePlugin(activity: Activity) : Plugin(activity) {
  private val host = activity as AppCompatActivity
  private var saving = false

  @Command
  fun save(invoke: Invoke) {
    host.lifecycleScope.launch {
      if (saving) {
        invoke.reject("正在保存诊断文件")
        return@launch
      }
      saving = true
      try {
        val (name, contents) = withContext(Dispatchers.IO) {
          val args = invoke.parseArgs(DiagnosticSaveArgs::class.java)
          args.fileName to args.content.toByteArray()
        }
        val result = selectDocument(name, invoke.id)
        if (result.resultCode == Activity.RESULT_CANCELED) {
          invoke.resolve()
          return@launch
        }
        val uri = result.data?.data
        check(result.resultCode == Activity.RESULT_OK && uri != null && uri.scheme == ContentResolver.SCHEME_CONTENT) {
          "系统未返回可写的文档位置"
        }
        val resolver = host.contentResolver
        val bytes = withContext(Dispatchers.IO) {
          writeDiagnostic(contents,
            { resolver.openOutputStream(uri, "wt") ?: error("无法打开诊断文件写入") },
            { resolver.openInputStream(uri) ?: error("无法回读诊断文件") },
          )
        }
        invoke.resolve(JSObject().apply {
          put("path", uri.toString())
          put("bytes", bytes)
        })
      } catch (e: Exception) {
        invoke.reject(e.message ?: e.toString(), e)
      } finally {
        saving = false
      }
    }
  }

  // 单次注册，选择器返回即释放回调，避免持有含整份诊断的 Invoke。
  private suspend fun selectDocument(name: String, id: Long): ActivityResult {
    val result = CompletableDeferred<ActivityResult>()
    val launcher = host.activityResultRegistry.register(
      "diagnostic-save-$id", ActivityResultContracts.StartActivityForResult()
    ) { result.complete(it) }
    try {
      launcher.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "application/json"
        putExtra(Intent.EXTRA_TITLE, name)
      })
      return result.await()
    } finally {
      launcher.unregister()
    }
  }
}

internal fun writeDiagnostic(
  contents: ByteArray,
  openOutput: () -> OutputStream,
  openInput: () -> InputStream,
): Int {
  require(contents.isNotEmpty()) { "诊断内容为空" }
  try {
    openOutput().use {
      it.write(contents)
      it.flush()
    }
  } catch (e: IOException) {
    throw IOException("写入失败，${e.message}", e)
  }
  // 输出关闭后重新打开同一文档，逐块比对 UTF-8 字节，直到文件结尾。
  try {
    openInput().use { input ->
      val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
      var offset = 0
      while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        check(n <= contents.size - offset) { "校验失败，文件超出预期大小" }
        for (i in 0 until n) {
          check(buffer[i] == contents[offset++]) { "校验失败，文件内容不符" }
        }
      }
      check(offset == contents.size) { "校验失败，回读 $offset 字节，应为 ${contents.size} 字节" }
    }
  } catch (e: IOException) {
    throw IOException("回读校验失败，${e.message}", e)
  }
  return contents.size
}
