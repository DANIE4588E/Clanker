package expo.modules.clankerhost

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.util.Log
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface

private const val TYPE = "_clanker._tcp."
private const val TAG = "ClankerHost"

/**
 * Finds paired devices again after their addresses changed: each one announces its port and device
 * id on the local network (mDNS), the desktop host likewise (desktop/host/src/mdns.rs).
 */
class Discovery(context: Context) {
  private val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager
  private var registration: NsdManager.RegistrationListener? = null
  private var search: NsdManager.DiscoveryListener? = null
  private val waiting = ArrayDeque<NsdServiceInfo>()
  private var resolving = false

  val found = java.util.concurrent.ConcurrentHashMap<String, List<String>>()

  fun start(deviceId: String, port: Int) {
    val nsd = nsd ?: return
    stop()
    val own = NsdServiceInfo().apply {
      serviceName = "clanker-${deviceId.take(12)}"
      serviceType = TYPE
      this.port = port
      setAttribute("id", deviceId)
    }
    registration = object : NsdManager.RegistrationListener {
      override fun onServiceRegistered(info: NsdServiceInfo) {}
      override fun onRegistrationFailed(info: NsdServiceInfo, code: Int) { registration = null }
      override fun onServiceUnregistered(info: NsdServiceInfo) {}
      override fun onUnregistrationFailed(info: NsdServiceInfo, code: Int) {}
    }
    search = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(type: String) {}
      override fun onDiscoveryStopped(type: String) {}
      override fun onStartDiscoveryFailed(type: String, code: Int) { search = null }
      override fun onStopDiscoveryFailed(type: String, code: Int) {}
      override fun onServiceLost(info: NsdServiceInfo) {}
      override fun onServiceFound(info: NsdServiceInfo) {
        synchronized(waiting) { waiting.addLast(info) }
        resolveNext()
      }
    }
    // Finding each other is a convenience: without it, saved addresses still work.
    runCatching { nsd.registerService(own, NsdManager.PROTOCOL_DNS_SD, registration) }.onFailure { registration = null }
    runCatching { nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, search) }.onFailure { search = null }
  }

  // The system resolves one service at a time.
  private fun resolveNext() {
    val next = synchronized(waiting) {
      if (resolving) return
      waiting.removeFirstOrNull()?.also { resolving = true } ?: return
    }
    val done = {
      synchronized(waiting) { resolving = false }
      resolveNext()
    }
    runCatching {
      @Suppress("DEPRECATION")
      nsd!!.resolveService(next, object : NsdManager.ResolveListener {
        override fun onResolveFailed(info: NsdServiceInfo, code: Int) = done()
        override fun onServiceResolved(info: NsdServiceInfo) {
          val id = info.attributes["id"]?.toString(Charsets.UTF_8)
          @Suppress("DEPRECATION")
          val host = info.host as? Inet4Address
          if (id != null && host != null) found[id] = listOf("http://${host.hostAddress}:${info.port}")
          done()
        }
      })
    }.onFailure { done() }
  }

  fun stop() {
    registration?.let { runCatching { nsd?.unregisterService(it) } }
    search?.let { runCatching { nsd?.stopServiceDiscovery(it) } }
    registration = null
    search = null
  }
}

/**
 * This phone's IPv4 addresses, home networks first, then others (VPNs such as Tailscale). Asked of
 * both Android's network list and Java's: either can leave some out, depending on the phone.
 */
fun addresses(context: Context): List<String> {
  val all = (fromNetworks(context) + fromInterfaces())
    .filterIsInstance<Inet4Address>()
    .filter { !it.isLoopbackAddress && !it.isLinkLocalAddress && !it.isAnyLocalAddress }
    .mapNotNull { it.hostAddress }
    // What a phone on an IPv6-only mobile network gives itself.
    .filter { !it.startsWith("192.0.0.") }
    .distinct()
  if (all.isEmpty()) Log.w(TAG, "This phone has no address other devices could reach it at.")
  return all.sortedBy { if (it.startsWith("192.168.")) 0 else if (it.startsWith("10.")) 1 else 2 }
}

// Mobile data gives an address nobody else can reach.
private fun isMobile(name: String?) = name != null && listOf("rmnet", "ccmni", "v4-rmnet", "v4-ccmni").any { name.startsWith(it) }

private fun fromNetworks(context: Context): List<InetAddress> = try {
  val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  @Suppress("DEPRECATION")
  manager.allNetworks.flatMap { network ->
    val can = manager.getNetworkCapabilities(network)
    val link = manager.getLinkProperties(network)
    // A VPN over mobile data counts as both.
    val mobile = can != null && can.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) && !can.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
    if (link == null || mobile || isMobile(link.interfaceName)) emptyList() else link.linkAddresses.map { it.address }
  }
} catch (e: Exception) {
  Log.w(TAG, "Couldn't read Android's networks", e)
  emptyList()
}

private fun fromInterfaces(): List<InetAddress> = try {
  NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
    .filter { !isMobile(it.name) && runCatching { it.isUp && !it.isLoopback }.getOrDefault(true) }
    .flatMap { it.inetAddresses.toList() }
} catch (e: Exception) {
  Log.w(TAG, "Couldn't read this phone's network interfaces", e)
  emptyList()
}
