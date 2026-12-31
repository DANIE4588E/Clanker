package expo.modules.clankerwhatsapp

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper

private const val CHANNEL = "clanker-whatsapp"
private const val NOTIFICATION = 7302
/** A little less than Android gives a short service, and as long as WhatsApp takes the code. */
private const val LIMIT_MS = 170_000L

/**
 * Shows the code while the user is in WhatsApp typing it in. Without it Android may stop Clanker
 * there, and the code only works for as long as the connection it came over lasts.
 */
class LinkingService : Service() {
  private val handler = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(NotificationManager::class.java)
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      // Made silent by the app, so it doesn't ring over what the user is doing.
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, getString(R.string.clanker_whatsapp_channel), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
      )
      Notification.Builder(this, CHANNEL)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val notification = builder
      .setSmallIcon(R.drawable.clanker_whatsapp_icon)
      .setContentTitle(intent?.getStringExtra("title") ?: "Clanker")
      .setContentText(intent?.getStringExtra("text"))
      .setContentIntent(open)
      .setOngoing(true)
      .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
    } else {
      startForeground(NOTIFICATION, notification)
    }
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed({ stopSelf() }, LIMIT_MS)
    return START_NOT_STICKY
  }

  // Android ends the app if a short service goes on after this.
  override fun onTimeout(startId: Int) = stopSelf()

  override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    super.onDestroy()
  }
}
