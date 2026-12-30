package expo.modules.mediasync

import android.content.ContentUris
import android.content.Context
import android.graphics.Bitmap
import android.os.CancellationSignal
import android.provider.MediaStore
import android.util.LruCache
import android.util.Size
import android.widget.ImageView
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference
import java.util.concurrent.Executors
import java.util.concurrent.Future

internal data class CameraRollImage(
  @Field val id: String,
  @Field val version: String,
  @Field val video: Boolean,
  @Field val preview: Boolean,
  @Field val detail: Boolean = false
) : Record

// Keep just the small bitmaps for the grid-to-viewer handoff. A preview never
// queues behind thumbnail requests, and a detached cell cancels its provider read.
@RequiresApi(29)
internal class CameraRollImageView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private companion object {
    val thumbnails = Executors.newFixedThreadPool(3)
    val previews = Executors.newFixedThreadPool(2)
    // The mounted grid already owns these bitmaps. Reuse them without extending their lifetime.
    val cache = LruCache<String, WeakReference<Bitmap>>(128)
  }

  private val image = ImageView(context).also { addView(it) }
  private val onError by EventDispatcher<Unit>()
  private val onPreviewSize by EventDispatcher()
  private var previewReady = false
  private var signal: CancellationSignal? = null
  private var task: Future<*>? = null
  internal var asset: CameraRollImage? = null
    set(value) {
      if (field == value) return
      if (field?.version != value?.version || field?.preview != value?.preview) {
        previewReady = false
        image.setImageDrawable(null)
      }
      field = value
      load()
    }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    load()
  }

  override fun onDetachedFromWindow() {
    cancel()
    super.onDetachedFromWindow()
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    image.layout(0, 0, width, height)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    load()
  }

  private fun cancel() {
    signal?.cancel()
    task?.cancel(true)
    signal = null
    task = null
  }

  private fun load() {
    cancel()
    val item = asset ?: return
    if (!isAttachedToWindow || width == 0 || height == 0) return
    image.scaleType = if (item.preview) ImageView.ScaleType.FIT_CENTER else ImageView.ScaleType.CENTER_CROP
    if (!previewReady) cache.get(item.version)?.get()?.let {
      image.setImageBitmap(it)
      if (!item.preview) return
    }
    // Keep the screen preview visible while decoding a bounded, more detailed local image.
    val size = if (item.detail) Size(maxOf(width, 3072), maxOf(height, 3072)) else Size(width, height)
    val request = CancellationSignal()
    signal = request
    task = (if (item.preview) previews else thumbnails).submit {
      val bitmap = try {
        request.throwIfCanceled()
        val base = if (item.video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val uri = ContentUris.withAppendedId(base, item.id.toLong())
        val resolver = context.contentResolver
        item.loadBitmap(
          decodePhoto = { decodeCameraRollPhoto(resolver, uri, size, request) },
          providerThumbnail = { resolver.loadThumbnail(uri, size, request) }
        )
      } catch (_: Exception) {
        null
      }
      if (!request.isCanceled) post {
        if (signal !== request) return@post
        if (bitmap == null) {
          if (!previewReady) onError(Unit)
        } else {
          image.setImageBitmap(bitmap)
          if (item.preview) {
            previewReady = true
            onPreviewSize(mapOf("width" to bitmap.width, "height" to bitmap.height))
          } else {
            cache.put(item.version, WeakReference(bitmap))
          }
        }
      }
    }
  }
}
