package expo.modules.clankerspeech

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Puts the phone in communication mode for a voice call (which is what lets echo cancellation work)
 * and sends it to a headset when there is one, otherwise the loudspeaker. Restores on [stop].
 */
@Suppress("DEPRECATION")
class CallAudio(context: Context) {
  private val manager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var active = false
  private var previousMode = AudioManager.MODE_NORMAL
  private var previousSpeaker = false
  private var focus: AudioFocusRequest? = null

  // Follows headsets being plugged in or removed mid-call.
  private val devices = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = route()
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = route()
  }

  @Synchronized
  fun start() {
    if (active) return
    active = true
    previousMode = manager.mode
    previousSpeaker = manager.isSpeakerphoneOn
    if (Build.VERSION.SDK_INT >= 26) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        .build()
      manager.requestAudioFocus(request)
      focus = request
    }
    manager.mode = AudioManager.MODE_IN_COMMUNICATION
    manager.registerAudioDeviceCallback(devices, Handler(Looper.getMainLooper()))
    route()
  }

  @Synchronized
  fun stop() {
    if (!active) return
    active = false
    manager.unregisterAudioDeviceCallback(devices)
    if (Build.VERSION.SDK_INT >= 31) manager.clearCommunicationDevice() else manager.isSpeakerphoneOn = previousSpeaker
    manager.mode = previousMode
    if (Build.VERSION.SDK_INT >= 26) focus?.let { manager.abandonAudioFocusRequest(it) }
    focus = null
  }

  @Synchronized
  private fun route() {
    if (!active) return
    runCatching {
      if (Build.VERSION.SDK_INT >= 31) {
        val preferred = listOf(
          AudioDeviceInfo.TYPE_WIRED_HEADSET,
          AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
          AudioDeviceInfo.TYPE_USB_HEADSET,
          AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
          AudioDeviceInfo.TYPE_BLE_HEADSET,
          AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
        )
        val available = manager.availableCommunicationDevices
        val device = preferred.firstNotNullOfOrNull { type -> available.firstOrNull { it.type == type } }
        if (device != null) manager.setCommunicationDevice(device)
      } else {
        val wired = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
          it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        manager.isSpeakerphoneOn = !wired
      }
    }
  }
}
