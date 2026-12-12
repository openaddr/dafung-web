package com.dafung.web

import java.io.ByteArrayOutputStream
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkReleaseTest {
  @Test
  fun comparesPublicReleaseNumericallyAndNeverDowngrades() {
    val apk = ApkRelease.fromHeaders(
      ApkRelease.MIME, "attachment; filename=\"v2026.10.10-aarch64.apk\"", 1000
    )
    assertTrue(apk.newerThan("2026.9.110"))
    assertTrue(apk.newerThan("2026.10.9"))
    assertFalse(apk.newerThan("2026.10.10"))
    assertFalse(apk.newerThan("2027.1.1"))
    assertThrows(IllegalStateException::class.java) {
      ApkRelease.fromHeaders(ApkRelease.MIME, "attachment; filename=\"v2026.10.10-x86.apk\"", 1000)
    }
  }

  @Test
  fun rejectsTruncatedAndOversizedDownloads() {
    val apk = ApkRelease("2026.12.1", 4)
    for (size in listOf(3, 5)) {
      assertThrows(IllegalStateException::class.java) {
        apk.copyApk(ByteArray(size).inputStream(), ByteArrayOutputStream()) { }
      }
    }
  }
}
