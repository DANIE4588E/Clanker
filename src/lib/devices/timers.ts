/**
 * Lets a timer that runs on its own (a poll, a watchdog, a retry in a moment) not be the reason a Node
 * process can’t close. The tests and command-line scripts run these modules directly, and would else
 * sit waiting for every interval the app started. React Native has no `unref`, so on a phone or in the
 * desktop window this changes nothing.
 *
 * Only for timers nothing is waiting on: a timer an `await` depends on has to keep the process alive.
 */
export function noHold<T>(timer: T): T {
  (timer as unknown as { unref?: () => void } | undefined)?.unref?.();
  return timer;
}
