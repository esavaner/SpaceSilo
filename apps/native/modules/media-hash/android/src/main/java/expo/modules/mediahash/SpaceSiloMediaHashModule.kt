package expo.modules.mediahash

import android.content.ContentResolver
import android.content.res.AssetFileDescriptor
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import android.system.StructStat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class SpaceSiloMediaHashModule : Module() {
  private val jobs = ConcurrentHashMap<Int, CancellationSignal>()

  // Foreground and headless runtimes share a single reader, separate from Expo's module queue.
  private companion object {
    val reader = Executors.newSingleThreadExecutor()
  }

  override fun definition() = ModuleDefinition {
    Name("SpaceSiloMediaHash")

    AsyncFunction("contentSize") { value: String, modified: Double? ->
      val uri = Uri.parse(value)
      check(uri.scheme == "content")
      val resolver = checkNotNull(appContext.reactContext).contentResolver
      contentVersion(resolver, uri, modified, null).size
    }

    AsyncFunction("hash") { id: Int, value: String, size: Double, _: String, modified: Double?, promise: Promise ->
      val resolver = checkNotNull(appContext.reactContext).contentResolver
      val signal = CancellationSignal()
      jobs[id] = signal
      reader.execute {
        try {
          val digest = hashLocal(resolver, Uri.parse(value), size.toLong(), modified, signal)
          promise.resolve(digest)
        } catch (_: Exception) {
          promise.resolve(null)
        } finally {
          jobs.remove(id)
        }
      }
    }

    AsyncFunction("cancel") { id: Int -> jobs[id]?.cancel() }
    OnDestroy { jobs.values.forEach { it.cancel() } }
  }
}

private data class ContentVersion(val size: Long?, val modified: Long?)

private fun contentVersion(
  resolver: ContentResolver, uri: Uri, expected: Double?, signal: CancellationSignal?
): ContentVersion {
  // Providers support different columns. Never fall back to counting bytes to find the size.
  return checkNotNull(resolver.query(uri, null, null, null, null, signal)).use { cursor ->
    check(cursor.moveToFirst())
    fun number(name: String): Long? = cursor.getColumnIndex(name)
      .takeIf { it >= 0 && !cursor.isNull(it) }?.let { cursor.getLong(it) }
    val modified = number(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
      ?: number(MediaStore.MediaColumns.DATE_MODIFIED)?.times(1000)
    check(modified == null || expected == null || modified == expected.toLong())
    ContentVersion(number(OpenableColumns.SIZE), modified)
  }
}

private fun StructStat.sameVersion(other: StructStat): Boolean =
  st_dev == other.st_dev && st_ino == other.st_ino && st_size == other.st_size &&
    if (Build.VERSION.SDK_INT >= 27) st_mtim == other.st_mtim && st_ctim == other.st_ctim
    else st_mtime == other.st_mtime && st_ctime == other.st_ctime

private fun hashLocal(
  resolver: ContentResolver, uri: Uri, size: Long, modified: Double?, signal: CancellationSignal
): String {
  check(uri.scheme == "file" || uri.scheme == "content")
  fun open(): AssetFileDescriptor {
    signal.throwIfCanceled()
    return checkNotNull(resolver.openAssetFileDescriptor(uri, "r", signal))
  }
  return open().use { source ->
    val before = Os.fstat(source.fileDescriptor)
    val regular = OsConstants.S_ISREG(before.st_mode)
    val version = if (uri.scheme == "content") contentVersion(resolver, uri, modified, signal) else null
    check(version == null || version.size == size)
    check(source.length < 0 || source.length == size)
    if (uri.scheme == "file") {
      // Expo MediaLibrary exposes MediaStore DATE_MODIFIED in whole seconds.
      check(regular && (modified == null || before.st_mtime == modified.toLong() / 1000))
    }
    // Pipes have no stable inode or modification time. Require provider evidence and
    // wait for readable data in short intervals so a stalled producer can be canceled.
    val pipe = if (regular) null else {
      check(version?.modified != null)
      arrayOf(StructPollfd().apply {
        fd = source.fileDescriptor
        events = OsConstants.POLLIN.toShort()
      })
    }
    source.createInputStream().use { input ->
      val digest = mediaDigest(input, size) {
        if (pipe != null) {
          while (!signal.isCanceled && Os.poll(pipe, 100) == 0) signal.throwIfCanceled()
        }
        signal.isCanceled
      }
      source.parcelFileDescriptor.checkError()
      if (version != null) check(version == contentVersion(resolver, uri, modified, signal))
      if (regular) {
        check(before.sameVersion(Os.fstat(source.fileDescriptor)))
        // A path or provider can now point at a replacement while the original is still open.
        open().use { current ->
          check(source.startOffset == current.startOffset && source.length == current.length)
          check(before.sameVersion(Os.fstat(current.fileDescriptor)))
        }
      }
      signal.throwIfCanceled()
      digest
    }
  }
}
