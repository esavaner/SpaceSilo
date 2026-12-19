package expo.modules.mediasync

import android.content.Context
import android.database.Cursor
import android.os.Build
import android.provider.MediaStore
import android.provider.MediaStore.Files.FileColumns
import androidx.annotation.RequiresApi

// The external collection can span several independent MediaStore databases.
// Query each volume's version once per batch. Never round a generation through JS.
private val versionColumns = if (Build.VERSION.SDK_INT >= 30)
  arrayOf("volume_name", "generation_added", "generation_modified") else emptyArray()

internal fun mediaStoreRevision(
  volume: String, version: String?, added: Long, modified: Long, seconds: Long, nowSeconds: Long
): String? {
  // MediaStore can skip a same-size rewrite within DATE_MODIFIED's one-second
  // window. A digest taken during that second cannot seed an unchanged run.
  if (seconds <= 0 || seconds >= nowSeconds) return null
  if (volume.isEmpty() || version.isNullOrEmpty() || added <= 0 || modified < added) return null
  return "$volume:$version:$added:$modified"
}

private fun Cursor.changeVersion(context: Context, versions: MutableMap<String, String?>): String? {
  if (Build.VERSION.SDK_INT < 30) return null
  val volume = getString(getColumnIndexOrThrow("volume_name")) ?: return null
  val seconds = getLong(getColumnIndexOrThrow("date_modified"))
  val added = getLong(getColumnIndexOrThrow("generation_added"))
  val modified = getLong(getColumnIndexOrThrow("generation_modified"))
  val version = versions.getOrPut(volume) { MediaStore.getVersion(context, volume) }
  return mediaStoreRevision(volume, version, added, modified, seconds, System.currentTimeMillis() / 1000)
}

// MediaStore applies the current photo grant. No EXIF or original reads.
internal fun cameraRollMembers(context: Context, ids: List<String>): List<Map<String, Any>> {
  require(ids.size in 1..100)
  val columns = assetColumns + versionColumns
  val selection = "media_type IN (1, 3, 0) AND _id IN (${ids.joinToString(",") { "?" }})"
  val assets = mutableListOf<Map<String, Any>>()
  val versions = mutableMapOf<String, String?>()
  context.contentResolver.query(
    MediaStore.Files.getContentUri("external"), columns, selection, ids.toTypedArray(), null
  )?.use {
    while (it.moveToNext()) {
      val asset = it.asset().toMutableMap()
      it.changeVersion(context, versions)?.let { version -> asset["changeVersion"] = version }
      assets.add(asset)
    }
  }
  return assets
}

// Match the exact Camera bucket and path used by the first Expo page.
internal fun cameraRollTimeline(context: Context, album: String): Map<String, Any> {
  val paths = Regex("""^/(?:storage/(?:emulated/\d+|[^/]+)|sdcard)/DCIM/Camera/[^/]+$""", RegexOption.IGNORE_CASE)
  val cursor = context.contentResolver.query(
    MediaStore.Files.getContentUri("external"), arrayOf("_id", "datetaken", "date_modified", "_data", "_size"),
    "media_type IN (1, 3, 0) AND bucket_id = ?", arrayOf(album), "datetaken DESC, date_modified DESC, _id DESC"
  ) ?: error("Cannot enumerate Camera Roll")
  val ids = mutableListOf<String>()
  val dates = mutableListOf<Double>()
  val sizes = mutableListOf<Double>()
  cursor.use {
    while (it.moveToNext()) {
      if (!paths.matches(it.getString(3) ?: continue)) continue
      ids.add(it.getString(0))
      sizes.add(it.getLong(4).toDouble())
      val taken = it.getLong(1)
      dates.add(if (taken == 0L) it.getLong(2) * 1000.0 else taken.toDouble())
    }
  }
  return mapOf("ids" to ids, "dates" to dates, "sizes" to sizes)
}

private val assetColumns = arrayOf("_id", "_data", "_display_name", "bucket_id", "media_type", "datetaken", "date_modified", "_size")

private fun Cursor.asset() = mapOf(
  "id" to getString(0),
  "uri" to "file://${getString(1)}",
  "filename" to getString(2),
  "albumId" to getString(3),
  "mediaType" to when (getInt(4)) {
    FileColumns.MEDIA_TYPE_IMAGE -> "photo"
    FileColumns.MEDIA_TYPE_VIDEO -> "video"
    else -> "unknown"
  },
  "creationTime" to getLong(5).toDouble(),
  "modificationTime" to getLong(6) * 1000.0,
  "size" to getLong(7).toDouble()
)

// One metadata scan per paged album. Only repeated prefixes can have siblings,
// including compound names. JS makes the exact stem and role decisions.
internal fun companionCandidates(context: Context, album: String): List<Map<String, Any>> {
  val cursor = context.contentResolver.query(
    MediaStore.Files.getContentUri("external"), assetColumns,
    "media_type IN (1, 3, 0) AND bucket_id = ?", arrayOf(album), null
  ) ?: error("Cannot enumerate album")
  return cursor.use {
    val first = mutableMapOf<String, Int>()
    val matches = mutableSetOf<Int>()
    while (it.moveToNext()) {
      val prefix = it.getString(2).substringBefore('.').lowercase()
      val other = first.putIfAbsent(prefix, it.position)
      if (other != null) {
        matches.add(other)
        matches.add(it.position)
      }
    }
    matches.sorted().map { position ->
      check(cursor.moveToPosition(position))
      cursor.asset()
    }
  }
}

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
    val changed = "$selection AND (generation_added > ? OR generation_modified > ?)"
    val changes = resolver.query(uri, assetColumns + versionColumns, changed, args + arrayOf("$since", "$since"), null) ?: return null
    val versions = mutableMapOf<String, String?>(volume to version)
    changes.use {
      if (it.count > 100) return result
      while (it.moveToNext()) {
        val evidence = it.changeVersion(context, versions) ?: return result
        assets.add(it.asset() + ("changeVersion" to evidence))
      }
    }
  }
  result["assets"] = assets
  return result
}
