/**
 * Settles as `promise` does, or rejects the moment `signal` aborts. Whatever the promise was doing
 * is left to wind down on its own (a tool's own abort handler kills its process or worker), so a
 * stopped reply never waits for work that's slow to notice it was stopped.
 */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal, reason = 'Stopped.'): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new Error(reason));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(reason));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}
