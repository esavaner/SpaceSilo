package expo.modules.mediasync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class CameraRollBitmapTest {
  private val photo = CameraRollImage("1", "v1", video = false, preview = false)

  @Test fun selfieTileAndPreviewUseTheSameOrientationWhenTheProviderMirrorsTheTile() {
    fun pixels(image: CameraRollImage) = image.loadBitmap(
      decodePhoto = { "ABC" },
      providerThumbnail = { "CBA" }
    )
    assertEquals("ABC", pixels(photo))
    assertEquals("ABC", pixels(photo.copy(preview = true)))
    assertEquals("ABC", pixels(photo.copy(preview = true, detail = true)))
  }

  @Test fun videoTilesStillUseTheProvider() {
    val video = photo.copy(video = true)
    assertEquals("frame", video.loadBitmap({ error("Tried to decode video as a photo") }, { "frame" }))
  }

  @Test fun onlyTilesFallBackToTheProviderForUndecodablePhotos() {
    fun load(image: CameraRollImage) = image.loadBitmap({ throw IOException() }, { "tile" })
    assertEquals("tile", load(photo))
    assertThrows(IOException::class.java) { load(photo.copy(preview = true)) }
  }
}
