package expo.modules.clankerwhatsapp

/**
 * The WhatsApp client (desktop/whatsapp), built for the phone by scripts/build-p2p.mjs. Not in every
 * build, so `available` comes first. It's only loaded once someone uses it.
 */
object Native {
  val available: Boolean by lazy {
    try {
      System.loadLibrary("clanker_whatsapp_android")
      true
    } catch (e: UnsatisfiedLinkError) {
      false
    }
  }

  /** Opens what's kept in `dir`, and connects when it was linked. Again does nothing. */
  external fun open(dir: String, cache: String)
  /** Blocks until it's done, which can take a minute. */
  external fun call(what: String, body: String): String
  /** Replaces a connection that may have died unnoticed. */
  external fun wake()
}
