package expo.modules.mediasync

import android.content.Context
import android.provider.MediaStore
import android.provider.MediaStore.Files.FileColumns
import androidx.annotation.RequiresApi

// A generation belongs to exactly one volume and MediaStore database version.
// The Expo fallback enumerates all mounted volumes.
@RequiresApi(30)
internal fun libraryChanges(context: Context, previous: String?, album: String?): Map<String, Any>? {
  val volume = MediaStore.VOLUME_EXTERNAL_PRIMARY
  if (MediaStore.getExternalVolumeNames(context) != setOf(volume)) return null
  val version = MediaStore.getVersion(context, volume) ?: return null
  val generation = MediaStore.getGeneration(context, volume)
  val token = "$version:$generation"
  val result = mutableMapOf<String, Any>("token" to token)
  val since = previous?.substringAfterLast(':')?.toLongOrNull()
  val incremental = since != null && since in 0..generation && previous.substringBeforeLast(':') == version
  val uri = MediaStore.Files.getContentUri(volume)
  // Match Expo's photo, video and unknown query. A count mismatch catches
  // deletions and moves out, which have no row in the scoped delta.
  val scope = if (album == null) "relative_path = ?" else "bucket_id = ?"
  val selection = "media_type IN (1, 3, 0) AND $scope"
  val args = arrayOf(album ?: "DCIM/Camera/")
  val resolver = context.contentResolver
  result["count"] = resolver.query(uri, arrayOf("_id"), selection, args, null)?.use { it.count } ?: return null
  if (!incremental) return result
  val assets = mutableListOf<Map<String, Any>>()
  if (since != generation) {
    val columns = arrayOf("_id", "_data", "_display_name", "bucket_id", "media_type", "datetaken", "date_modified")
    val changed = "$selection AND (generation_added > ? OR generation_modified > ?)"
    val changes = resolver.query(uri, columns, changed, args + arrayOf("$since", "$since"), null) ?: return null
    changes.use {
      if (it.count > 100) return result
      while (it.moveToNext()) {
        assets.add(mapOf(
          "id" to it.getString(0),
          "uri" to "file://${it.getString(1)}",
          "filename" to it.getString(2),
          "albumId" to it.getString(3),
          "mediaType" to when (it.getInt(4)) {
            FileColumns.MEDIA_TYPE_IMAGE -> "photo"
            FileColumns.MEDIA_TYPE_VIDEO -> "video"
            else -> "unknown"
          },
          "creationTime" to it.getLong(5).toDouble(),
          "modificationTime" to it.getLong(6) * 1000.0
        ))
      }
    }
  }
  result["assets"] = assets
  return result
}
