package expo.modules.clankerhost

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.util.Log
import java.io.File

/**
 * Reaching paired devices from any network, without an address (experimental, off unless the user
 * turns it on): desktop/p2p, built for the phone by scripts/build-p2p.mjs. Not in every build, so
 * `available` comes first.
 */
object P2p {
  val available: Boolean = try {
    System.loadLibrary("clanker_p2p")
    true
  } catch (e: UnsatisfiedLinkError) {
    false
  }

  private external fun newSecret(): ByteArray
  private external fun start(context: Context, secret: ByteArray, port: Int): String
  private external fun stop()
  private external fun setPeers(ids: Array<String>)
  private external fun ports(): Array<String>
  private external fun routes(): Array<String>
  private external fun networkChanged()

  private var watching: ConnectivityManager.NetworkCallback? = null

  /** What other devices find this one by, while it's on. */
  @Volatile var id: String? = null
    private set

  /** Starts, leading other devices to this phone's listener at `port`. */
  @Synchronized
  fun open(context: Context, port: Int) {
    close(context)
    val app = context.applicationContext
    id = start(app, secret(app), port)
    val manager = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    // Android doesn't tell native code when the network changes.
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = networkChanged()
      override fun onLost(network: Network) = networkChanged()
      override fun onLinkPropertiesChanged(network: Network, link: LinkProperties) = networkChanged()
    }
    runCatching { manager.registerDefaultNetworkCallback(callback) }
      .onSuccess { watching = callback }
      .onFailure { Log.w("ClankerHost", "Network changes won't be noticed", it) }
  }

  @Synchronized
  fun close(context: Context) {
    watching?.let { callback ->
      val manager = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      runCatching { manager?.unregisterNetworkCallback(callback) }
    }
    watching = null
    if (id != null) stop()
    id = null
  }

  /** Lets in the devices with these ids, and no others. */
  fun let(ids: List<String>) {
    if (id != null) setPeers(ids.toTypedArray())
  }

  /** The address on this phone that leads to each device, by its id here. */
  fun urls() = if (id == null) emptyMap() else pairs(ports()).mapValues { "http://127.0.0.1:${it.value}" }

  /** "direct" or "relay", for each device that's connected. */
  fun connected() = if (id == null) emptyMap() else pairs(routes())

  private fun pairs(all: Array<String>) = all.associate { it.substringBefore('=') to it.substringAfter('=') }

  /** This phone's secret key. Not backed up: on another phone it would be two devices with one id. */
  private fun secret(context: Context): ByteArray {
    val file = File(context.noBackupFilesDir, "clanker-node.key")
    runCatching { file.readBytes() }.getOrNull()?.takeIf { it.size == 32 }?.let { return it }
    return newSecret().also { file.writeBytes(it) }
  }
}
