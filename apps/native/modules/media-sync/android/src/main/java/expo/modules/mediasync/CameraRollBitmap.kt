package expo.modules.mediasync

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.net.Uri
import android.os.CancellationSignal
import android.util.Size
import androidx.annotation.RequiresApi
import java.io.IOException
import kotlin.math.min
import kotlin.math.roundToInt

internal fun isMirroredOrientation(orientation: Int) = when (orientation) {
  ExifInterface.ORIENTATION_FLIP_HORIZONTAL, ExifInterface.ORIENTATION_FLIP_VERTICAL,
  ExifInterface.ORIENTATION_TRANSPOSE, ExifInterface.ORIENTATION_TRANSVERSE -> true
  else -> false
}

// MediaStore can rotate an embedded JPEG thumbnail but lose its reflection.
// The original decoder applies all eight EXIF transforms, including on a grid-sized decode.
private fun hasMirroredThumbnail(resolver: ContentResolver, uri: Uri, request: CancellationSignal): Boolean =
  try {
    resolver.openFileDescriptor(uri, "r", request)?.use { file ->
      val exif = ExifInterface(file.fileDescriptor)
      exif.hasThumbnail() && isMirroredOrientation(exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, 0))
    } == true
  } catch (_: IOException) {
    false
  }

@RequiresApi(29)
internal fun cameraRollBitmap(
  resolver: ContentResolver, uri: Uri, size: Size, request: CancellationSignal, preview: Boolean, jpeg: Boolean
): Bitmap {
  if (!preview && (!jpeg || !hasMirroredThumbnail(resolver, uri, request))) {
    return resolver.loadThumbnail(uri, size, request)
  }
  request.throwIfCanceled()
  return ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
    request.throwIfCanceled()
    val scale = min(size.width.toDouble() / info.size.width, size.height.toDouble() / info.size.height)
    if (scale < 1) decoder.setTargetSize(
      (info.size.width * scale).roundToInt().coerceAtLeast(1),
      (info.size.height * scale).roundToInt().coerceAtLeast(1)
    )
  }
}
