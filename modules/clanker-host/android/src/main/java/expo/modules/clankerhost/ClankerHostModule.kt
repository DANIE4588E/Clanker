package expo.modules.clankerhost

import android.content.Context
import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

private const val PROTOCOL = 2
private const val MAX_BODY = 64 * 1024 * 1024
private const val MAX_STRANGER_BODY = 32 * 1024
private const val ANSWER_SECONDS = 120L
// Registered in JS (src/lib/devices/host.ts); keeps its timers running while in the background.
private const val KEEP_ALIVE_TASK = "ClankerHostKeepAlive"

class HostException(message: String) : CodedException(message)

class StartOptions : Record {
  @Field val deviceId: String = ""
  @Field val name: String = ""
  @Field val os: String = ""
  @Field val port: Int = 0
}

class Peer : Record {
  @Field val id: String = ""
  @Field val token: String = ""
  @Field val name: String = ""
  @Field val permission: String = "read"
  @Field val deviceId: String = ""
  @Field val node: String? = null
}

/**
 * The phone's side of the device API (desktop/host/src/device.rs is a computer's). It answers
 * /v1/info itself and hands /v1/pair and /v1/app/<method> to the app, once it has checked that they
 * come from a paired device. Pairing proves itself with the code, which the app checks.
 */
class ClankerHostModule : Module() {
  @Volatile private var me = StartOptions()
  @Volatile private var peers: Map<String, Peer> = emptyMap()
  private var server: HttpServer? = null
  private var discovery: Discovery? = null
  private val waiting = ConcurrentHashMap<String, CompletableFuture<Reply>>()
  private var keepAliveTask = -1
  @Volatile private var anywhere = false

  private val context: Context
    get() = appContext.reactContext ?: throw HostException("The app context is gone.")

  override fun definition() = ModuleDefinition {
    Name("ClankerHost")

    Events("onRequest")

    OnDestroy { close() }

    AsyncFunction("start") { options: StartOptions ->
      me = options
      server?.let { return@AsyncFunction it.port }
      val next = HttpServer(
        maxBody = { _, path, headers ->
          if (path.startsWith("/v1/app/") && peers.containsKey(headers["x-clanker-peer"])) MAX_BODY else MAX_STRANGER_BODY
        },
        handle = ::answer,
      )
      next.start(options.port)
      server = next
      discovery = Discovery(context).also { it.start(options.deviceId, next.port) }
      openAnywhere()
      next.port
    }

    AsyncFunction("stop") { close() }

    Function("setPeers") { list: List<Peer> ->
      peers = list.associateBy { it.id }
      P2p.let(list.mapNotNull { it.node })
    }

    // Whether this build can be reached from any network (see P2p).
    Function("canAnywhere") { P2p.available }

    AsyncFunction("setAnywhere") { on: Boolean ->
      anywhere = on && P2p.available
      if (!anywhere) P2p.close(context) else if (P2p.id == null) openAnywhere()
      P2p.id
    }

    Function("routes") { byDevice(P2p.connected()) }

    Function("reply") { id: String, status: Int, body: String ->
      waiting.remove(id)?.complete(Reply(status, body.toByteArray()))
      Unit
    }

    Function("urls") { server?.port?.let { port -> addresses(context).map { "http://$it:$port" } } ?: emptyList<String>() }

    Function("found") {
      val all = discovery?.found?.toMap().orEmpty().toMutableMap()
      for ((id, url) in byDevice(P2p.urls())) all[id] = all[id].orEmpty() + url
      all
    }

    AsyncFunction("setForeground") { on: Boolean, title: String, text: String ->
      val intent = Intent(context, ReachableService::class.java).putExtra("title", title).putExtra("text", text)
      if (on) {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
      } else {
        context.stopService(intent)
      }
      keepTimers(on)
    }.runOnQueue(Queues.MAIN)
  }

  private fun openAnywhere() {
    val port = server?.port ?: return
    if (!anywhere) return
    P2p.open(context, port)
    P2p.let(peers.values.mapNotNull { it.node })
  }

  /** What's known by a device's node, under the device's id instead. */
  private fun byDevice(nodes: Map<String, String>) =
    peers.values.mapNotNull { peer -> nodes[peer.node]?.let { peer.deviceId to it } }.toMap()

  private fun close() {
    appContext.reactContext?.let { P2p.close(it) }
    discovery?.stop()
    discovery = null
    server?.stop()
    server = null
  }

  private fun keepTimers(on: Boolean) {
    val react = appContext.reactContext as? ReactContext ?: return
    val tasks = HeadlessJsTaskContext.getInstance(react)
    if (on) {
      if (!tasks.isTaskRunning(keepAliveTask)) {
        keepAliveTask = tasks.startTask(HeadlessJsTaskConfig(KEEP_ALIVE_TASK, Arguments.createMap(), 0, true))
      }
    } else if (keepAliveTask >= 0) {
      tasks.finishTask(keepAliveTask)
      keepAliveTask = -1
    }
  }

  private fun error(status: Int, message: String, headers: Map<String, String> = emptyMap()) =
    Reply(status, JSONObject().put("error", message).toString().toByteArray(), headers)

  private fun answer(request: Request): Reply {
    if (request.method == "POST" && request.path == "/v1/pair") return ask("pair", null, request)
    val (peerId, nonce) = try {
      Auth.verify(request, me.deviceId) { peers[it]?.token }
    } catch (e: Auth.Refused) {
      val headers = mutableMapOf("x-clanker-error" to e.code)
      if (e.status == 401) {
        headers["x-clanker-auth"] = "v1"
        headers["x-clanker-time"] = System.currentTimeMillis().toString()
      }
      return error(e.status, e.message ?: "Refused.", headers)
    }
    val peer = peers[peerId] ?: return error(401, "This device was unpaired.")
    if (request.method == "GET" && request.path == "/v1/info") {
      val body = JSONObject()
        .put("protocol", PROTOCOL)
        .put("deviceId", me.deviceId)
        .put("name", me.name)
        .put("os", me.os)
        .put("shell", "")
        .put("folders", JSONArray())
        .put("permission", peer.permission)
        .put("appOpen", true)
        .put("time", System.currentTimeMillis())
        .toString().toByteArray()
      return Reply(200, body, mapOf("x-clanker-response-signature" to Auth.signReply(peer.token, nonce, me.deviceId, body)))
    }
    if (request.method == "POST" && request.path.startsWith("/v1/app/")) return ask(request.path.removePrefix("/v1/app/"), peerId, request)
    return error(404, "Files and commands on a phone can't be used from other devices.")
  }

  /** Has the app answer, waiting for it on this connection's thread. */
  private fun ask(method: String, peerId: String?, request: Request): Reply {
    val id = UUID.randomUUID().toString()
    val answer = CompletableFuture<Reply>()
    waiting[id] = answer
    return try {
      sendEvent("onRequest", mapOf("id" to id, "method" to method, "peerId" to peerId, "body" to String(request.body), "address" to request.address))
      answer.get(ANSWER_SECONDS, TimeUnit.SECONDS)
    } catch (e: TimeoutException) {
      error(504, "Clanker on that device didn't answer in time.")
    } catch (e: Exception) {
      error(503, "Clanker isn't open on that device.")
    } finally {
      waiting.remove(id)
    }
  }
}
