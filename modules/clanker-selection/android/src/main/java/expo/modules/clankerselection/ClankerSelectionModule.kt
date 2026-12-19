package expo.modules.clankerselection

import android.content.Context
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.ViewConfiguration
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import kotlin.math.hypot

/**
 * A stretch of text (a reply, a message) selected as one: holding on any text in it selects a word
 * there, and the handles then carry the selection across every text view inside, which Android's
 * own selection can't do, as it stays within one view. The text inside isn't natively selectable;
 * views tagged with the skip nativeID (labels, buttons) are left out.
 *
 * The touches go on to the content as usual; only once a hold turns into a selection does this take
 * the rest of the gesture, which then drags out the selection.
 */
class SelectionScopeView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  // How far the finger must go after a hold selects a word before the selection follows it, so a
  // finger that shifts a little while holding keeps just the word.
  private val dragSlop = slop * 3
  private var downX = 0f
  private var downY = 0f
  private var down: MotionEvent? = null
  // Whether this gesture became a selection, so the rest of it drags the selection out.
  private var selecting = false
  // Whether the finger has gone past dragSlop since the hold, and the selection now follows it.
  private var extending = false
  // Set while the hold cancels the content's own touch handling, a cancel this sends itself.
  private var cancellingContent = false
  /** Whether this is the side chat's own text, where "Ask in side chat" reads "Ask again here". */
  var side = false

  private val longPress = Runnable {
    val event = down ?: return@Runnable
    if (!Selector.begin(this, event.rawX, event.rawY)) return@Runnable
    selecting = true
    extending = false
    performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    // The content (links, buttons) and the list around stop following the finger.
    val cancel = MotionEvent.obtain(event.downTime, SystemClock.uptimeMillis(), MotionEvent.ACTION_CANCEL, event.x, event.y, 0)
    cancellingContent = true
    super.dispatchTouchEvent(cancel)
    cancellingContent = false
    cancel.recycle()
    parent?.requestDisallowInterceptTouchEvent(true)
    NativeGestureUtil.notifyNativeGestureStarted(this, event)
  }

  /** Inside another scope, which selects for it. */
  private val nested: Boolean
    get() {
      var p = parent
      while (p != null) {
        if (p is SelectionScopeView) return true
        p = p.parent
      }
      return false
    }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    // Yoga lays out React children directly; prevent ExpoView's LinearLayout from re-laying them out horizontally.
  }

  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    if (selecting) {
      if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
        selecting = false
        Selector.endExtend()
      } else {
        when (ev.actionMasked) {
          MotionEvent.ACTION_MOVE -> {
            if (!extending && hypot(ev.rawX - downX, ev.rawY - downY) > dragSlop) extending = true
            if (extending) Selector.extend(ev.rawX, ev.rawY)
          }
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
            selecting = false
            NativeGestureUtil.notifyNativeGestureEnded(this, ev)
            Selector.endExtend()
          }
        }
        return true
      }
    }
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        removeCallbacks(longPress)
        down?.recycle()
        down = MotionEvent.obtain(ev)
        downX = ev.rawX
        downY = ev.rawY
        val hit = !nested && Selector.hits(this, ev.rawX, ev.rawY)
        if (hit) {
          postDelayed(longPress, ViewConfiguration.getLongPressTimeout().toLong())
        }
        // Return true when armed so an enclosing ScrollView delivers MOVE/UP/CANCEL to cancel longPress.
        return super.dispatchTouchEvent(ev) || hit
      }
      MotionEvent.ACTION_MOVE -> if (hypot(ev.rawX - downX, ev.rawY - downY) > slop) removeCallbacks(longPress)
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> removeCallbacks(longPress)
    }
    return super.dispatchTouchEvent(ev)
  }

  /**
   * When the chat list (a gesture-handler native gesture) takes a touch to scroll, gesture-handler's
   * root stops dispatching it down the tree and instead cancels the views under the finger through
   * `onTouchEvent`, so `dispatchTouchEvent` above never hears the gesture end. Without this, a hold
   * still pending when the scroll starts would fire mid-scroll and select text.
   */
  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_CANCEL && !cancellingContent) {
      removeCallbacks(longPress)
      if (selecting) {
        selecting = false
        NativeGestureUtil.notifyNativeGestureEnded(this, event)
        Selector.endExtend()
      }
    }
    return super.onTouchEvent(event)
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    removeCallbacks(longPress)
    selecting = false
    Selector.scopeDetached(this)
  }
}

class ClankerSelectionModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ClankerSelection")

    Events("onAsk")

    OnCreate {
      current = this@ClankerSelectionModule
    }

    OnDestroy {
      if (current === this@ClankerSelectionModule) current = null
      Selector.clear()
    }

    // Whether the screen has a side chat that "Ask in side chat" can quote into.
    Function("setSideChat") { on: Boolean ->
      Selector.sideChat = on
    }

    View(SelectionScopeView::class) {
      Prop("side") { view: SelectionScopeView, side: Boolean ->
        view.side = side
      }
    }
  }

  companion object {
    /** Where "Ask Clanker" and "Ask in side chat" send the selected text. */
    internal var current: ClankerSelectionModule? = null

    /** `target` is "chat" (the chat's box) or "side" (the side chat's). */
    internal fun ask(text: String, target: String) {
      current?.sendEvent("onAsk", mapOf("text" to text, "target" to target))
    }
  }
}
