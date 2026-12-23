package expo.modules.mediasync

import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.common.LifecycleState
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Both Expo runtimes and the service live in the app process. Serialize ownership
// on the main thread. A process death drops the claim, never the persisted run.
class SpaceSiloMediaSyncModule : Module() {
  internal companion object {
    var owner: SpaceSiloMediaSyncModule? = null
      private set
  }

  internal var token: String? = null
    private set
  internal var service: BackupService? = null
  internal var body = ""
  private var scheduled = false
  private var stopped = false
  private var timers: HeadlessJsTaskContext? = null
  private var taskId: Int? = null

  override fun definition() = ModuleDefinition {
    Name("SpaceSiloMediaSync")
    Events("stop")

    View(CameraRollImageView::class) {
      Events("onError", "onPreviewSize")
      Prop("asset") { view: CameraRollImageView, asset: CameraRollImage? -> view.asset = asset }
      OnViewDestroys { view: CameraRollImageView -> view.asset = null }
    }

    AsyncFunction("cameraRollMembers") { ids: List<String> ->
      cameraRollMembers(checkNotNull(appContext.reactContext), ids)
    }

    AsyncFunction("cameraRollTimeline") { album: String ->
      cameraRollTimeline(checkNotNull(appContext.reactContext), album)
    }

    AsyncFunction("companionCandidates") { album: String ->
      companionCandidates(checkNotNull(appContext.reactContext), album)
    }

    AsyncFunction("libraryChanges") { previous: String?, album: String? ->
      if (Build.VERSION.SDK_INT < 30) null
      else libraryChanges(checkNotNull(appContext.reactContext), previous, album)
    }

    AsyncFunction("claim") { id: String, background: Boolean ->
      val current = owner
      if (current != null) {
        if (!background && current.scheduled) current.interrupt()
        return@AsyncFunction false
      }
      owner = this@SpaceSiloMediaSyncModule
      token = id
      scheduled = background
      stopped = false
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("begin") { id: String, channel: String, title: String, text: String, cancel: String ->
      val context = appContext.reactContext as? ReactContext ?: return@AsyncFunction false
      if (token != id || stopped || scheduled || context.lifecycleState != LifecycleState.RESUMED) {
        return@AsyncFunction false
      }
      val manager = context.getSystemService(NotificationManager::class.java)
      if (!manager.areNotificationsEnabled() || (Build.VERSION.SDK_INT >= 26 &&
          (manager.getNotificationChannel(channel)?.importance ?: 0) == 0)) return@AsyncFunction false
      try {
        // A foreground service alone doesn't prevent React Native pausing the runner's timers.
        timers = HeadlessJsTaskContext.getInstance(context)
        taskId = timers?.startTask(HeadlessJsTaskConfig("SpaceSiloBackupTimers", WritableNativeMap(), 0, true))
        body = text
        val intent = Intent(context, BackupService::class.java)
          .putExtra("token", id).putExtra("channel", channel)
          .putExtra("title", title).putExtra("cancel", cancel)
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        true
      } catch (_: RuntimeException) {
        finishTimers()
        false
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("progress") { id: String, text: String ->
      if (token == id && !stopped) {
        body = text
        service?.update(text)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("release") { id: String ->
      if (token == id) release()
    }.runOnQueue(Queues.MAIN)

    OnDestroy { Handler(Looper.getMainLooper()).post { release() } }
  }

  internal fun interrupt(cancel: Boolean = false) {
    if (stopped || token == null) return
    stopped = true
    service?.finish()
    sendEvent("stop", mapOf("token" to token, "cancel" to cancel, "at" to System.currentTimeMillis().toDouble()))
  }

  private fun finishTimers() {
    taskId?.let { timers?.finishTask(it) }
    taskId = null
    timers = null
  }

  private fun release() {
    if (owner !== this) return
    owner = null
    token = null
    service?.finish()
    service = null
    finishTimers()
  }
}
