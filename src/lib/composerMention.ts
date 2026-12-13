/**
 * Mentions sent to the message box from elsewhere on screen (the desktop workbench's Files tab): a
 * file or folder of a workspace, written into the box as if picked from its "@" list. The box on
 * screen listens while its screen has focus.
 */

/**
 * A file or folder by its workspace's key (see Workspace), its path in it ("/"-separated) and where
 * it is on disk. In the chat's own workspace it's mentioned by path; a file of another chat's goes
 * along as a copy, attached, and is mentioned by name.
 */
export type FileMention = { workspace: string; path: string; folder: boolean; uri: string };

/** Takes a mention into the box, or says why it can't. */
type Taker = (mention: FileMention) => { ok: true } | { ok: false; reason: string };

const takers: Taker[] = [];

/** Listens for mentions until the returned function is called. The latest listener takes them. */
export function onFileMention(take: Taker) {
  takers.push(take);
  return () => {
    const at = takers.lastIndexOf(take);
    if (at >= 0) takers.splice(at, 1);
  };
}

/** Writes the mention into the message box on screen, or says why it couldn't. */
export function mentionInComposer(mention: FileMention): { ok: true } | { ok: false; reason: string } {
  const take = takers[takers.length - 1];
  return take ? take(mention) : { ok: false, reason: 'Open a chat to mention files in its message box.' };
}
