package expo.modules.clankerwhatsapp

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.SystemClock
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.concurrent.thread

private const val TAG = "ClankerWhatsApp"
/** Off screen for longer than this, the connection may be dead without knowing it. */
private const val AWAY_MS = 30_000L

class WhatsAppException(message: String) : CodedException(message)

/**
 * The user's own WhatsApp, linked to this phone's Clanker as a device of its own. The keys and
 * messages are in the app's private storage and never backed up: restored on another phone, two
 * copies would fight over one link.
 */
class ClankerWhatsAppModule : Module() {
  @Volatile private var opened = false
  @Volatile private var leftAt = 0L
  private var watching: ConnectivityManager.NetworkCallback? = null

  private val context: Context
    get() = appContext.reactContext ?: throw WhatsAppException("The app context is gone.")

  override fun definition() = ModuleDefinition {
    Name("ClankerWhatsApp")

    // Once linked, it connects as the app starts, so new messages are there when they're asked for.
    OnCreate {
      val app = appContext.reactContext?.applicationContext ?: return@OnCreate
      if (File(app.noBackupFilesDir, "whatsapp/linked").exists()) {
        thread(name = "whatsapp-open") {
          runCatching { open(app) }.onFailure { Log.w(TAG, "WhatsApp didn't start", it) }
        }
      }
    }

    OnDestroy {
      watching?.let { runCatching { manager(context)?.unregisterNetworkCallback(it) } }
      watching = null
    }

    OnActivityEntersBackground { leftAt = SystemClock.elapsedRealtime() }

    OnActivityEntersForeground {
      val left = leftAt
      leftAt = 0
      if (opened && left > 0 && SystemClock.elapsedRealtime() - left > AWAY_MS) wake()
    }

    Function("available") { Native.available }

    AsyncFunction("call") Coroutine { what: String, body: String ->
      withContext(Dispatchers.IO) {
        open(context.applicationContext)
        Native.call(what, body)
      }
    }

    AsyncFunction("keepLinking") { title: String, text: String ->
      val intent = Intent(context, LinkingService::class.java).putExtra("title", title).putExtra("text", text)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
      Unit
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopLinking") {
      context.stopService(Intent(context, LinkingService::class.java))
      Unit
    }.runOnQueue(Queues.MAIN)
  }

  @Synchronized
  private fun open(app: Context) {
    if (opened) return
    if (!Native.available) throw WhatsAppException("This build of Clanker can’t link WhatsApp.")
    Native.open(app.noBackupFilesDir.path, app.cacheDir.path)
    opened = true
    watch(app)
  }

  private fun wake() {
    thread(name = "whatsapp-wake") { runCatching { Native.wake() } }
  }

  private fun manager(app: Context) = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

  /** A connection made over one network doesn't carry on over the next. */
  private fun watch(app: Context) {
    // It's told of the network there is now right away, which is no change.
    var current: Network? = null
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        val changed = current != null && current != network
        current = network
        if (changed) wake()
      }
    }
    runCatching { manager(app)?.registerDefaultNetworkCallback(callback) }
      .onSuccess { watching = callback }
      .onFailure { Log.w(TAG, "Network changes won't be noticed", it) }
  }
}
