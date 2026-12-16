package expo.modules.clankerhost

import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Request signing, as desktop/host/src/auth.rs has it and src/lib/remote/signing.ts makes it. */
object Auth {
  /** How far a request's clock may be from this phone's. */
  private const val WINDOW_MS = 5 * 60 * 1000L
  private const val MAX_NONCES = 20_000

  private val HEX = Regex("[0-9a-f]+", RegexOption.IGNORE_CASE)
  private val seen = LinkedHashMap<String, Long>()

  class Refused(val status: Int, val code: String, message: String) : Exception(message)

  fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

  fun sha256(data: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(data))

  private fun hmac(key: String, message: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(key.toByteArray(), "HmacSHA256"))
    return hex(mac.doFinal(message.toByteArray()))
  }

  private fun same(a: String, b: String) = MessageDigest.isEqual(a.toByteArray(), b.toByteArray())

  fun signReply(token: String, nonce: String, hostId: String, body: ByteArray) =
    "v1=" + hmac(token, listOf("clanker-resp-v1", nonce, hostId, sha256(body)).joinToString("\n"))

  /** The peer a request comes from and its nonce, or throws Refused. */
  fun verify(request: Request, hostId: String, tokenOf: (String) -> String?): Pair<String, String> {
    fun refuse(code: String, message: String): Nothing = throw Refused(401, code, message)
    val h = request.headers
    val peer = h["x-clanker-peer"] ?: refuse("unpaired", "This device isn't paired with this one.")
    val signature = h["x-clanker-signature"] ?: refuse("unsigned", "This request is not signed.")
    val timestamp = h["x-clanker-timestamp"] ?: ""
    val nonce = h["x-clanker-nonce"] ?: ""
    val hash = h["x-clanker-content-sha256"] ?: ""
    val time = timestamp.takeIf { it.length <= 16 }?.toLongOrNull()
    if (time == null || nonce.length !in 32..128 || !HEX.matches(nonce)) refuse("bad_signature", "Malformed request signature.")
    if (h["x-clanker-bridge"] != hostId) throw Refused(409, "wrong_host", "This address now belongs to a different device.")
    val token = tokenOf(peer) ?: refuse("unpaired", "This device was unpaired. Pair it again.")
    val message = listOf("clanker-v1", request.method, request.path, timestamp, nonce, hostId, hash).joinToString("\n")
    if (!same(signature, "v1=" + hmac(token, message))) refuse("bad_signature", "Invalid request signature. Pair the devices again.")
    val now = System.currentTimeMillis()
    if (kotlin.math.abs(now - time) > WINDOW_MS) refuse("clock", "This device's clock is too far from the other's.")
    if (sha256(request.body) != hash) refuse("bad_signature", "Request body does not match its signature.")
    synchronized(seen) {
      val old = seen.entries.iterator()
      while (old.hasNext()) if (old.next().value < now || seen.size > MAX_NONCES) old.remove() else break
      if (seen.containsKey(nonce)) refuse("replayed", "This request was already used.")
      seen[nonce] = time + WINDOW_MS
    }
    return peer to nonce
  }
}
