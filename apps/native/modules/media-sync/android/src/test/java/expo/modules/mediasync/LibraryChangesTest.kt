package expo.modules.mediasync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LibraryChangesTest {
  @Test fun requiresSettledTimeAndConsistentGenerationHistory() {
    for (time in listOf(0L, 10L, 11L)) {
      assertNull(mediaStoreRevision("primary", "db", 1, 2, time, 10))
    }
    assertNull(mediaStoreRevision("primary", null, 1, 2, 9, 10))
    assertNull(mediaStoreRevision("primary", "db", 0, 2, 9, 10))
    assertNull(mediaStoreRevision("primary", "db", 2, 1, 9, 10))
  }

  @Test fun preservesVolumeAndGenerationBeyondJavascriptIntegerPrecision() {
    val generation = 9007199254740993L
    assertEquals("primary:db:1:9007199254740993", mediaStoreRevision("primary", "db", 1, generation, 9, 10))
  }
}
