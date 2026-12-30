package expo.modules.mediasync

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.CancellationSignal
import android.util.Size
import androidx.annotation.RequiresApi
import java.io.IOException
import kotlin.math.min
import kotlin.math.roundToInt

// MediaStore thumbnails can mirror selfies independently of the original's EXIF tags.
// Decode both sizes from the same photo whenever the device can read it.
internal inline fun <T> CameraRollImage.loadBitmap(decodePhoto: () -> T, providerThumbnail: () -> T): T {
  if (video) return providerThumbnail()
  return try {
    decodePhoto()
  } catch (error: IOException) {
    if (preview) throw error // Let the viewer try the backed-up photo.
    providerThumbnail()
  }
}

@RequiresApi(29)
internal fun decodeCameraRollPhoto(resolver: ContentResolver, uri: Uri, size: Size, request: CancellationSignal): Bitmap {
  val source = ImageDecoder.createSource {
    resolver.openTypedAssetFileDescriptor(uri, "image/*", null, request) ?: throw IOException()
  }
  return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
    request.throwIfCanceled()
    val scale = min(size.width.toDouble() / info.size.width, size.height.toDouble() / info.size.height)
    if (scale < 1) decoder.setTargetSize(
      (info.size.width * scale).roundToInt().coerceAtLeast(1),
      (info.size.height * scale).roundToInt().coerceAtLeast(1)
    )
  }
}
