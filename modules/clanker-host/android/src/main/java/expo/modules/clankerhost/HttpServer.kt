package expo.modules.clankerhost

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

class Request(val method: String, val path: String, val headers: Map<String, String>, val body: ByteArray, val address: String)

class Reply(val status: Int, val body: ByteArray, val headers: Map<String, String> = emptyMap())

private const val MAX_HEAD = 32 * 1024
private const val MAX_CONNECTIONS = 32
// An idle connection waits this long for its next request.
private const val IDLE_MS = 30_000

/**
 * As much of HTTP/1.1 as Clanker's own requests need: bodies with a Content-Length, kept-alive
 * connections, a thread for each. `maxBody` says how much a request may send, going by its head
 * alone, so a stranger can't fill the phone's memory.
 */
class HttpServer(
  private val maxBody: (method: String, path: String, headers: Map<String, String>) -> Int,
  private val handle: (Request) -> Reply,
) {
  private val threads = ThreadPoolExecutor(0, MAX_CONNECTIONS, 20, TimeUnit.SECONDS, SynchronousQueue())
  private var socket: ServerSocket? = null
  private val open = mutableSetOf<Socket>()

  val port: Int
    get() = socket?.localPort ?: 0

  /** Listens on the first of a few ports from `preferred` that is free, or any. */
  fun start(preferred: Int) {
    val server = (preferred until preferred + 8).plus(0).firstNotNullOf { port ->
      val s = ServerSocket()
      try {
        s.reuseAddress = true
        s.bind(InetSocketAddress(port))
        s
      } catch (e: IOException) {
        s.close()
        if (port == 0) throw e else null
      }
    }
    socket = server
    Thread({
      while (!server.isClosed) {
        val client = try {
          server.accept()
        } catch (e: IOException) {
          if (server.isClosed) break
          continue
        }
        synchronized(open) { open.add(client) }
        try {
          threads.execute { serve(client) }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
          close(client)
        }
      }
    }, "clanker-host").apply { isDaemon = true }.start()
  }

  fun stop() {
    socket?.close()
    synchronized(open) { open.toList() }.forEach(::close)
    threads.shutdown()
  }

  private fun close(client: Socket) {
    synchronized(open) { open.remove(client) }
    try {
      client.close()
    } catch (_: IOException) {}
  }

  private fun serve(client: Socket) {
    try {
      client.tcpNoDelay = true
      client.soTimeout = IDLE_MS
      val input = BufferedInputStream(client.getInputStream(), 64 * 1024)
      while (true) {
        val head = readHead(input) ?: return
        val lines = head.split("\r\n")
        val first = lines[0].split(' ')
        if (first.size != 3) return
        val headers = HashMap<String, String>()
        for (line in lines.drop(1)) {
          val colon = line.indexOf(':')
          if (colon > 0) headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
        }
        val (method, path) = first
        val length = headers["content-length"]?.toLongOrNull() ?: 0
        val limit = maxBody(method, path, headers)
        if (headers.containsKey("transfer-encoding") || length < 0 || length > limit) {
          write(client, Reply(413, "{\"error\":\"That request is too large.\"}".toByteArray()), false)
          return
        }
        if (headers["expect"]?.lowercase() == "100-continue") {
          client.getOutputStream().write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray())
        }
        val body = ByteArray(length.toInt())
        var read = 0
        while (read < body.size) {
          val n = input.read(body, read, body.size - read)
          if (n < 0) return
          read += n
        }
        val keep = headers["connection"]?.lowercase() != "close" && first[2] != "HTTP/1.0"
        write(client, if (method == "OPTIONS") Reply(204, ByteArray(0)) else handle(Request(method, path, headers, body, client.inetAddress?.hostAddress ?: "")), keep)
        if (!keep) return
      }
    } catch (_: IOException) {
      // The other side went away, or an idle connection timed out.
    } finally {
      close(client)
    }
  }

  /** The request line and headers, or null at the end of the connection. */
  private fun readHead(input: InputStream): String? {
    val out = ByteArrayOutputStream()
    var matched = 0
    while (matched < 4) {
      val b = input.read()
      if (b < 0 || out.size() > MAX_HEAD) return null
      out.write(b)
      matched = if (b == "\r\n\r\n"[matched].code) matched + 1 else if (b == '\r'.code) 1 else 0
    }
    return out.toString("UTF-8").dropLast(4)
  }

  private fun write(client: Socket, reply: Reply, keep: Boolean) {
    val head = StringBuilder("HTTP/1.1 ${reply.status} ${if (reply.status < 400) "OK" else "Error"}\r\n")
    head.append("Content-Length: ${reply.body.size}\r\n")
    if (reply.body.isNotEmpty()) head.append("Content-Type: application/json\r\n")
    head.append("Connection: ${if (keep) "keep-alive" else "close"}\r\n")
    // Every request proves itself with a signature, so any page may ask (as on the desktop host).
    head.append("Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, POST\r\nAccess-Control-Expose-Headers: *\r\n")
    for ((name, value) in reply.headers) head.append("$name: $value\r\n")
    head.append("\r\n")
    val out = client.getOutputStream()
    out.write(head.toString().toByteArray())
    out.write(reply.body)
    out.flush()
  }
}
