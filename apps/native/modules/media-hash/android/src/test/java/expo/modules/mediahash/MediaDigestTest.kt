package expo.modules.mediahash

import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class MediaDigestTest {
  @Test fun matchesNodeAcrossBufferBoundaries() {
    // Node createHash('sha256') over bytes[i] = i % 251.
    val vectors = mapOf(
      0 to "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      262143 to "067ccdeccdcd73938e58ab56ed6a497dbcf95163d4a2e7cb03ee232499dce995",
      262144 to "31a1f9dea0169551092d05e8bf4a446228c8c3eb4c9b713c66adcb7fd53c89be",
      262145 to "6a102a35ef13d267bf487c1520d82b4ff541787bc8c288ccf98aeebe7686016a",
      1048577 to "5769f52bc3eef28afa39c6fc68cadb7d0bd69812ae3a3d71452f519ec3c7aa56"
    )
    for ((length, expected) in vectors) {
      val input = ByteArrayInputStream(ByteArray(length) { (it % 251).toByte() })
      assertEquals(expected, mediaDigest(input, length.toLong()) { false })
    }
  }

  @Test fun rejectsShortLongAndFailedReads() {
    for (size in listOf(2L, 4L)) {
      assertThrows(IllegalStateException::class.java) {
        mediaDigest(ByteArray(3).inputStream(), size) { false }
      }
    }
    val broken = object : InputStream() {
      override fun read(): Int = throw IOException()
    }
    assertThrows(IOException::class.java) { mediaDigest(broken, 1) { false } }
  }

  @Test fun cancelsBeforeReadingAnotherBuffer() {
    val input = ByteArrayInputStream(ByteArray(524288))
    assertThrows(IllegalStateException::class.java) {
      mediaDigest(input, 524288) { input.available() < 524288 }
    }
    assertEquals(262144, input.available())
  }
}
