package expo.modules.clankerspeech

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.util.Log

private class Chunk(val rate: Int, val data: ByteArray)

/**
 * Streams mono PCM16 chunks to the call audio path, back to back. Every touch of the track happens
 * under [lock] and writes never block, so an interrupt can't be followed by stale audio.
 */
class PcmOutput {
  private val lock = Object()
  private val queue = ArrayDeque<Chunk>()
  private var queued = 0 // bytes
  private var offset = 0 // bytes of the first chunk already written
  private var track: AudioTrack? = null
  private var rate = 0
  private var written = 0 // frames; compared by subtraction, like the 32-bit playback head
  private var audibleEnd = 0 // [written] after the last real (not padding) frame
  private var padding = 0 // silent bytes still to write
  private var closed = false

  private val writer = Thread({ writeLoop() }, "clanker-pcm-out").apply { start() }

  fun play(data: ByteArray, sampleRate: Int) {
    if (data.size < 2 || sampleRate !in 4000..192000) return
    synchronized(lock) {
      // Models send a reply faster than it plays; this only bounds a runaway stream (~5 min at 24 kHz).
      if (closed || queued + data.size > 15_000_000) return
      queue.addLast(Chunk(sampleRate, if (data.size % 2 == 0) data else data.copyOf(data.size - 1)))
      queued += data.size and 1.inv()
      padding = 0
      lock.notifyAll()
    }
  }

  val playing: Boolean
    get() = synchronized(lock) {
      queue.isNotEmpty() || track?.let { audibleEnd - it.playbackHeadPosition > 0 } == true
    }

  /** Drops everything queued and buffered. */
  fun interrupt() = synchronized(lock) {
    queue.clear()
    queued = 0
    offset = 0
    padding = 0
    // A new track per interrupt: the head position of a flushed one resets at an unreliable time.
    releaseTrack()
    lock.notifyAll()
  }

  fun close() = synchronized(lock) {
    closed = true
    interrupt()
  }

  // Callers hold the lock.
  private fun releaseTrack() {
    track?.let {
      runCatching {
        it.pause()
        it.flush()
      }
      runCatching { it.release() }
    }
    track = null
    written = 0
    audibleEnd = 0
  }

  private fun createTrack(sampleRate: Int): AudioTrack {
    val min = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val builder = AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(sampleRate)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
          .build()
      )
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setBufferSizeInBytes(maxOf(min, sampleRate / 10)) // at least 50 ms
    if (Build.VERSION.SDK_INT >= 26) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
    val t = builder.build()
    try {
      check(t.state == AudioTrack.STATE_INITIALIZED) { "AudioTrack did not initialise" }
      // Start after 20 ms rather than a full buffer.
      if (Build.VERSION.SDK_INT >= 31) t.setStartThresholdInFrames(sampleRate / 50)
      t.play()
    } catch (e: Throwable) {
      t.release()
      throw e
    }
    return t
  }

  private fun writeLoop() {
    val silence = ByteArray(4096)
    synchronized(lock) {
      while (!closed) {
        try {
          val chunk = queue.firstOrNull()
          var out = track
          if (chunk == null) {
            if (out == null || padding <= 0) {
              lock.wait()
              continue
            }
            val n = out.write(silence, 0, minOf(padding, silence.size), AudioTrack.WRITE_NON_BLOCKING)
            if (n < 0) releaseTrack()
            if (n > 0) {
              padding -= n
              written += n / 2
            } else {
              lock.wait(5)
            }
            continue
          }
          if (out == null || rate != chunk.rate) {
            // Let the old rate finish before switching.
            if (out != null && audibleEnd - out.playbackHeadPosition > 0) {
              lock.wait(5)
              continue
            }
            releaseTrack()
            out = createTrack(chunk.rate)
            track = out
            rate = chunk.rate
          }
          val n = out.write(chunk.data, offset, minOf(chunk.data.size - offset, rate / 25), AudioTrack.WRITE_NON_BLOCKING)
          if (n < 0) {
            // The audio route died; rebuild on the next pass.
            releaseTrack()
            lock.wait(20)
            continue
          }
          offset += n
          written += n / 2
          audibleEnd = written
          if (offset >= chunk.data.size) {
            queue.removeFirst()
            queued -= chunk.data.size
            offset = 0
            // Before Android 12 a track only starts once its buffer fills, so push short tails out.
            if (queue.isEmpty() && Build.VERSION.SDK_INT < 31) padding = out.bufferSizeInFrames * 2
          }
          if (n == 0) lock.wait(5)
        } catch (e: InterruptedException) {
          return
        } catch (e: Throwable) {
          Log.w("ClankerSpeech", "Playback failed", e)
          queue.clear()
          queued = 0
          offset = 0
          releaseTrack()
        }
      }
    }
  }
}
