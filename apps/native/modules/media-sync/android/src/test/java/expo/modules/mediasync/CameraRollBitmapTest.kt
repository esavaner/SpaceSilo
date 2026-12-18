package expo.modules.mediasync

import org.junit.Assert.assertEquals
import org.junit.Test

class CameraRollBitmapTest {
  @Test fun mirroredSelfiesNeedMoreThanMediaStoreRotation() {
    assertEquals(listOf(2, 4, 5, 7), (0..8).filter(::isMirroredOrientation))
  }
}
