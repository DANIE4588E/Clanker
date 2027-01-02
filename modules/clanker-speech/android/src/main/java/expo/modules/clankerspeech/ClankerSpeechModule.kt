package expo.modules.clankerspeech

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.sqrt

private const val SAMPLE_RATE = 16000
// Ten minutes at 16 kHz mono: the cap a single dictation can reach.
private const val MAX_SAMPLES = SAMPLE_RATE * 60 * 10
// A voice call has no length limit: it keeps only this much unpolled audio.
private const val CALL_BUFFER = SAMPLE_RATE * 30

class SpeechException(message: String) : CodedException(message)

/**
 * Also streams PCM playback for voice calls (see [PcmOutput] and [CallAudio]).
 *
 * Records the microphone as 16 kHz mono PCM16 (the format the on-device speech models expect) and
 * lets JS poll the samples by offset. All slicing, transcription and insertion live in TS so the
 * phone and the desktop host behave the same.
 */
class ClankerSpeechModule : Module() {
  private val lock = Any()
  private var pcm = ShortArray(SAMPLE_RATE * 30)
  private var count = 0 // samples recorded, the offset space of poll
  private var base = 0 // offset of pcm[0]; above zero only once a call drops old audio
  private var level = 0f
  private var recording = false
  private var error: String? = null
  private var thread: Thread? = null
  @Volatile private var stopRequested = false
  private var generation = 0

  // Guarded by audioLock, never taken while holding lock.
  private val audioLock = Any()
  private var callMic = false
  private var output: PcmOutput? = null
  private var outputToken = 0
  private var callAudio: CallAudio? = null

  override fun definition() = ModuleDefinition {
    Name("ClankerSpeech")

    Function("isRecording") { synchronized(lock) { recording } }

    AsyncFunction("start") {
      startRecording(false)
    }

    // Echo-cancelled, unlimited length, small reads.
    AsyncFunction("startCall") {
      startRecording(true)
    }

    // Playback is synchronous so that chunks and interrupts keep the order JS sends them in.
    Function("openPlayer") {
      synchronized(audioLock) {
        output?.close()
        output = PcmOutput()
        updateCallAudio()
        ++outputToken
      }
    }

    Function("play") { token: Int, data: ByteArray, rate: Int ->
      player(token)?.play(data, rate)
      Unit
    }

    Function("interrupt") { token: Int ->
      player(token)?.interrupt()
      Unit
    }

    Function("isPlaying") { token: Int -> player(token)?.playing ?: false }

    Function("closePlayer") { token: Int ->
      synchronized(audioLock) {
        if (token == outputToken) closeOutput()
      }
    }

    AsyncFunction("poll") { since: Int ->
      synchronized(lock) {
        val from = since.coerceIn(base, count)
        val n = count - from
        val bytes = ByteArray(n * 2)
        for (i in 0 until n) {
          val v = pcm[from - base + i].toInt()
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
        base = 0
        level = 0f
        error = null
      }
    }

    OnDestroy {
      stopRecording()
      synchronized(audioLock) { closeOutput() }
    }
  }

  private fun player(token: Int): PcmOutput? = synchronized(audioLock) { output?.takeIf { token == outputToken } }

  // Callers hold audioLock.
  private fun closeOutput() {
    output?.close()
    output = null
    updateCallAudio()
  }

  // Callers hold audioLock. Call routing lasts while the call microphone or a player is open.
  private fun updateCallAudio() {
    if (callMic || output != null) {
      val context = appContext.reactContext ?: return
      runCatching { (callAudio ?: CallAudio(context).also { callAudio = it }).start() }
    } else {
      runCatching { callAudio?.stop() }
    }
  }

  private fun hasPermission(): Boolean {
    val context = appContext.reactContext ?: return false
    return context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
  }

  private fun startRecording(call: Boolean) {
    if (!hasPermission()) throw SpeechException("Microphone permission is needed to record.")
    stopRecording()
    val gen: Int
    synchronized(lock) {
      count = 0
      base = 0
      level = 0f
      error = null
      recording = true
      generation++
      gen = generation
    }
    stopRequested = false
    synchronized(audioLock) {
      callMic = call
      updateCallAudio()
    }
    val t = Thread({ recordLoop(gen, call) }, "clanker-speech")
    thread = t
    t.start()
  }

  private fun recordLoop(gen: Int, call: Boolean) {
    val minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val bufSize = maxOf(minBuf, SAMPLE_RATE / 2)
    var rec: AudioRecord? = null
    val effects = mutableListOf<AudioEffect>()
    try {
      // VOICE_RECOGNITION keeps the raw voice signal (less processing than MIC on some phones);
      // VOICE_COMMUNICATION is the echo-cancelled call path.
      val source = if (call) MediaRecorder.AudioSource.VOICE_COMMUNICATION else MediaRecorder.AudioSource.VOICE_RECOGNITION
      rec = AudioRecord(source, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize * 2)
      if (rec.state != AudioRecord.STATE_INITIALIZED) {
        rec.release()
        rec = AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize * 2)
      }
      if (rec.state != AudioRecord.STATE_INITIALIZED) throw SpeechException("Couldn't open the microphone.")
      if (call) {
        val session = rec.audioSessionId
        runCatching {
          if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(session)?.let { it.enabled = true; effects.add(it) }
        }
        runCatching {
          if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(session)?.let { it.enabled = true; effects.add(it) }
        }
      }
      val chunk = ShortArray(if (call) SAMPLE_RATE / 50 else SAMPLE_RATE / 10) // 20 ms or 100 ms
      rec.startRecording()
      while (!stopRequested) {
        val read = rec.read(chunk, 0, chunk.size)
        if (read > 0) {
          synchronized(lock) {
            if (generation != gen) break
            val room = if (call) Int.MAX_VALUE - count else MAX_SAMPLES - count
            val n = minOf(read, room)
            if (call && count - base + n > CALL_BUFFER) {
              val keep = CALL_BUFFER / 2
              System.arraycopy(pcm, count - base - keep, pcm, 0, keep)
              base = count - keep
            }
            ensureCapacity(count - base + n)
            System.arraycopy(chunk, 0, pcm, count - base, n)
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
      effects.forEach { runCatching { it.release() } }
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
    synchronized(audioLock) {
      if (callMic) {
        callMic = false
        updateCallAudio()
      }
    }
  }

  // Callers hold the lock.
  private fun ensureCapacity(n: Int) {
    if (n <= pcm.size) return
    var size = pcm.size
    while (size < n) size *= 2
    pcm = pcm.copyOf(size)
  }
}
