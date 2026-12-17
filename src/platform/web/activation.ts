/**
 * Whether the user just clicked, tapped or typed in an iframe, as its parent page can tell.
 *
 * Input inside an iframe never reaches the parent's own event listeners, but the browser still
 * notes it there: the iframe becomes the parent's focused element, and the user activation that the
 * click gives the frame also activates its ancestors (navigator.userActivation, ~5 s in Chromium).
 * Neither can be faked by the framed page's scripts. Where the browser lacks userActivation (old
 * WebKit), focus alone has to do.
 */
export function frameActivated(
  frame: unknown,
  doc: { activeElement: unknown } | undefined,
  nav: { userActivation?: { isActive: boolean } } | undefined
): boolean {
  if (!frame || !doc || doc.activeElement !== frame) return false;
  const ua = nav?.userActivation;
  return ua ? ua.isActive === true : true;
}
