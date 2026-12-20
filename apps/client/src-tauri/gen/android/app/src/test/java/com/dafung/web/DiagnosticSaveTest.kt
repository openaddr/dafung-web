package com.dafung.web

import java.io.ByteArrayOutputStream
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DiagnosticSaveTest {
  private val json = """{"gameId":"三国","log":"${"魏".repeat(25000)}"}""".toByteArray()

  @Test
  fun readsAfterCloseAndRejectsEmptyTruncatedOrChangedFiles() {
    var closed = false
    val output = object : ByteArrayOutputStream() {
      override fun close() { closed = true }
    }
    assertEquals(json.size, writeDiagnostic(json, { output }) {
      assertTrue(closed)
      output.toByteArray().inputStream()
    })
    for (file in listOf(ByteArray(0), json.copyOf(500), json + 1, json.clone().apply { this[10]++ })) {
      assertThrows(IllegalStateException::class.java) {
        writeDiagnostic(json, { ByteArrayOutputStream() }) { file.inputStream() }
      }
    }
  }

  @Test
  fun rejectsCloseFailureBeforeReading() {
    val output = object : ByteArrayOutputStream() {
      override fun close() { throw IOException("空间不足") }
    }
    assertThrows(IOException::class.java) {
      writeDiagnostic(json, { output }) { error("关闭失败后不应校验") }
    }
  }
}
