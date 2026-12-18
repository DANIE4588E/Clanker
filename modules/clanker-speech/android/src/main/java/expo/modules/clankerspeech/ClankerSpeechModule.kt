package expo.modules.clankerspeech

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.sqrt

private const val SAMPLE_RATE = 16000
// Ten minutes at 16 kHz mono: the cap a single dictation can reach.
private const val MAX_SAMPLES = SAMPLE_RATE * 60 * 10

class SpeechException(message: String) : CodedException(message)

/**
 * Records the microphone as 16 kHz mono PCM16 (the format the on-device speech models expect) and
 * lets JS poll the samples by offset. All slicing, transcription and insertion live in TS so the
 * phone and the desktop host behave the same.
 */
class ClankerSpeechModule : Module() {
  private val lock = Any()
  private var pcm = ShortArray(SAMPLE_RATE * 30)
  private var count = 0
  private var level = 0f
  private var recording = false
  private var error: String? = null
  private var thread: Thread? = null
  @Volatile private var stopRequested = false
  private var generation = 0

  override fun definition() = ModuleDefinition {
    Name("ClankerSpeech")

    Function("isRecording") { synchronized(lock) { recording } }

    AsyncFunction("start") {
      startRecording()
    }

    AsyncFunction("poll") { since: Int ->
      synchronized(lock) {
        val from = since.coerceIn(0, count)
        val n = count - from
        val bytes = ByteArray(n * 2)
        for (i in 0 until n) {
          val v = pcm[from + i].toInt()
          bytes[i * 2] = (v and 0xff).toByte()
          bytes[i * 2 + 1] = ((v shr 8) and 0xff).toByte()
        }
        mapOf(
          "pcm" to Base64.encodeToString(bytes, Base64.NO_WRAP),
          "total" to count,
          "level" to level,
          "recording" to recording,
          "error" to error
        )
      }
    }

    AsyncFunction("stop") {
      stopRecording()
    }

    AsyncFunction("cancel") {
      stopRecording()
      synchronized(lock) {
        count = 0
        level = 0f
        error = null
      }
    }

    OnDestroy {
      stopRecording()
    }
  }

  private fun hasPermission(): Boolean {
    val context = appContext.reactContext ?: return false
    return context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
  }

  private fun startRecording() {
    if (!hasPermission()) throw SpeechException("Microphone permission is needed to record.")
    stopRecording()
    val gen: Int
    synchronized(lock) {
      count = 0
      level = 0f
      error = null
      recording = true
      generation++
      gen = generation
    }
    stopRequested = false
    val t = Thread({ recordLoop(gen) }, "clanker-speech")
    thread = t
    t.start()
  }

  private fun recordLoop(gen: Int) {
    val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val bufSize = maxOf(minBuf, SAMPLE_RATE / 2)
    var rec: AudioRecord? = null
    try {
      // VOICE_RECOGNITION keeps the raw voice signal (less processing than MIC on some phones).
      rec = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize * 2)
      if (rec.state != AudioRecord.STATE_INITIALIZED) {
        rec.release()
        rec = AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize * 2)
      }
      if (rec.state != AudioRecord.STATE_INITIALIZED) throw SpeechException("Couldn't open the microphone.")
      val chunk = ShortArray(SAMPLE_RATE / 10) // 100 ms
      rec.startRecording()
      while (!stopRequested) {
        val read = rec.read(chunk, 0, chunk.size)
        if (read > 0) {
          synchronized(lock) {
            if (generation != gen) break
            val room = MAX_SAMPLES - count
            val n = minOf(read, room)
            ensureCapacity(count + n)
            System.arraycopy(chunk, 0, pcm, count, n)
            count += n
            var sum = 0.0
            for (i in 0 until n) {
              val v = chunk[i] / 32768.0
              sum += v * v
            }
            level = minOf(1.0, sqrt(sum / maxOf(1, n))).toFloat()
            if (n < read) {
              error = "Recording reached the 10 minute limit."
              stopRequested = true
            }
          }
        } else if (read < 0) {
          synchronized(lock) {
            if (generation == gen) {
              error = "Microphone read failed ($read)."
              recording = false
            }
          }
          break
        }
      }
      runCatching { rec.stop() }
    } catch (e: Throwable) {
      synchronized(lock) {
        if (generation == gen && error == null) error = e.message ?: "The microphone failed."
      }
    } finally {
      runCatching { rec?.release() }
      synchronized(lock) {
        if (generation == gen) recording = false
      }
    }
  }

  private fun stopRecording() {
    val t: Thread?
    synchronized(lock) {
      stopRequested = true
      recording = false
      t = thread
      thread = null
    }
    if (t != null && t !== Thread.currentThread()) runCatching { t.join(600) }
  }

  // Callers hold the lock.
  private fun ensureCapacity(n: Int) {
    if (n <= pcm.size) return
    var size = pcm.size
    while (size < n) size *= 2
    pcm = pcm.copyOf(size)
  }
}
