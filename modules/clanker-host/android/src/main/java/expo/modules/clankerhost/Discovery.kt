package expo.modules.clankerhost

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.net.Inet4Address
import java.net.NetworkInterface

private const val TYPE = "_clanker._tcp."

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

/** This phone's IPv4 addresses, home networks first, then others (VPNs such as Tailscale). */
fun addresses(): List<String> {
  val all = runCatching { NetworkInterface.getNetworkInterfaces().toList() }.getOrDefault(emptyList())
    // Mobile data gives an address nobody else can reach.
    .filter { it.isUp && !it.isLoopback && !it.name.startsWith("rmnet") && !it.name.startsWith("ccmni") }
    .flatMap { it.inetAddresses.toList() }
    .filterIsInstance<Inet4Address>()
    .filter { !it.isLinkLocalAddress }
    .mapNotNull { it.hostAddress }
  return all.distinct().sortedBy { if (it.startsWith("192.168.")) 0 else if (it.startsWith("10.")) 1 else 2 }
}
