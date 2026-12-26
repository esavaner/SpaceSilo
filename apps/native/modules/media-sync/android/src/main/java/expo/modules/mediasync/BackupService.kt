package expo.modules.mediasync

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.PowerManager

// Execution only. No account, paths, credentials or independent upload loop.
class BackupService : Service() {
  private val notificationId = 139
  private var builder: Notification.Builder? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var token: String? = null

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val owner = StowfinchMediaSyncModule.owner
    val id = intent?.getStringExtra("token")
    if (owner == null || id == null || owner.token != id) {
      if (token == null) stopSelf(startId)
      return START_NOT_STICKY
    }
    if (intent.action == "cancel") {
      owner.interrupt(cancel = true)
      return START_NOT_STICKY
    }

    token = id
    owner.service = this
    try {
      val open = Intent(Intent.ACTION_VIEW, Uri.parse("stowfinch:///sync")).setPackage(packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val stop = Intent(this, BackupService::class.java).setAction("cancel").putExtra("token", id)
      val cancel = PendingIntent.getService(this, id.hashCode(), stop, PendingIntent.FLAG_IMMUTABLE)
      @Suppress("DEPRECATION")
      val notification = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, intent.getStringExtra("channel"))
        else Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
      builder = notification
        .setSmallIcon(android.R.drawable.stat_sys_upload)
        .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
        .setContentTitle(intent.getStringExtra("title"))
        .setContentText(owner.body)
        .setOnlyAlertOnce(true).setOngoing(true).setShowWhen(false)
        .addAction(Notification.Action.Builder(null, intent.getStringExtra("cancel"), cancel).build())
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(notificationId, notification.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(notificationId, notification.build())
      }
      val power = getSystemService(PowerManager::class.java)
      wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Stowfinch:PhotoBackup").apply {
        setReferenceCounted(false)
        acquire(10 * 60_000L)
      }
    } catch (_: RuntimeException) {
      owner.interrupt()
    }
    return START_NOT_STICKY
  }

  internal fun update(text: String) {
    val notification = builder ?: return
    try {
      val manager = getSystemService(NotificationManager::class.java)
      if (!manager.areNotificationsEnabled()) return expire()
      manager.notify(notificationId, notification.setContentText(text).build())
      wakeLock?.acquire(10 * 60_000L)
    } catch (_: RuntimeException) {
      expire()
    }
  }

  internal fun finish() {
    if (token == null) return
    token = null
    builder = null
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun expire() {
    val current = StowfinchMediaSyncModule.owner
    if (current != null && current.token == token) current.interrupt()
    else finish()
  }

  override fun onTimeout(startId: Int, fgsType: Int) = expire()

  override fun onDestroy() {
    if (token != null) {
      expire()
      finish()
    }
    super.onDestroy()
  }
}
