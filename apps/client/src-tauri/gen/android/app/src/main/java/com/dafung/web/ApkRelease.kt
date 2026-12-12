package com.dafung.web

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection

private val versionPattern = Regex("""[0-9]{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9][0-9]*)""")

internal data class ApkRelease(val version: String, val bytes: Long) {
  init {
    require(versionPattern.matches(version) && bytes > 0) { "安装包版本或大小无效" }
  }

  fun newerThan(installed: String): Boolean {
    require(versionPattern.matches(installed)) { "本机版本号无效" }
    val local = installed.split('.')
    for ((index, part) in version.split('.').withIndex()) {
      val order = part.toInt().compareTo(local[index].toInt())
      if (order != 0) return order > 0
    }
    return false
  }

  fun downloadTo(url: URL, file: File, onChunk: (Int) -> Unit) {
    request(url, "GET") { actual, connection ->
      check(actual == this) { "公服版本已变化，请重新检查更新" }
      connection.inputStream.use { input ->
        file.outputStream().use { output -> copyApk(input, output, onChunk) }
      }
    }
  }

  fun copyApk(input: InputStream, output: OutputStream, onChunk: (Int) -> Unit) {
    val buffer = ByteArray(64 * 1024)
    var received = 0L
    while (true) {
      val count = input.read(buffer)
      if (count == -1) break
      received += count
      check(received <= bytes) { "安装包超过预期大小" }
      output.write(buffer, 0, count)
      onChunk((received * 100 / bytes).toInt())
    }
    check(received == bytes) { "安装包下载不完整，请重试" }
  }

  companion object {
    const val MIME = "application/vnd.android.package-archive"
    private val disposition = Regex("attachment; filename=\"v([0-9.]+)-aarch64\\.apk\"")

    fun fromHeaders(type: String?, filename: String?, bytes: Long): ApkRelease {
      check(type == MIME && filename != null) { "公服未提供安卓安装包" }
      val match = disposition.matchEntire(filename) ?: error("公服安装包名称无效")
      return ApkRelease(match.groupValues[1], bytes)
    }

    // /download 随公服切版，检查和下载都要核对实际响应，不跟随重定向。
    fun <T> request(url: URL, method: String, read: (ApkRelease, HttpsURLConnection) -> T): T {
      val connection = url.openConnection() as HttpsURLConnection
      try {
        connection.requestMethod = method
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 20_000
        connection.setRequestProperty("Accept-Encoding", "identity")
        val status = connection.responseCode
        check(status == 200) { "公服下载请求失败（HTTP $status）" }
        val release = fromHeaders(
          connection.contentType,
          connection.getHeaderField("Content-Disposition"),
          connection.contentLengthLong,
        )
        return read(release, connection)
      } finally {
        connection.disconnect()
      }
    }
  }
}
