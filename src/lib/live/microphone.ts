/** Dictation and both live modes use one process-wide recorder, even across composers. */
let busy = false;
export const callInProgress = () => busy;

export async function withCallMic<T extends { ended: Promise<string> }>(start: () => Promise<T>): Promise<T> {
  if (busy) throw new Error('End the current voice session first.');
  busy = true;
  const release = () => { busy = false; };
  try {
    const session = await start();
    void session.ended.then(release, release);
    return session;
  } catch (error) {
    release();
    throw error;
  }
}
