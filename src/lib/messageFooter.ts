/** Local message time, matching the compact date/time shown beside the message actions. */
const messageTime = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
});

export function formatMessageTime(createdAt: number): string {
  return Number.isFinite(createdAt) && !Number.isNaN(new Date(createdAt).getTime())
    ? messageTime.format(createdAt)
    : '';
}

/**
 * Only a mouse-like primary pointer hides footers. Touch and native keep their controls visible.
 * Opacity reserves the footer's space and leaves its buttons in the keyboard/accessibility tree;
 * focusing one reveals the row before it can be activated. No React hover state, so entering a
 * long reply doesn't re-render its Markdown, tools or widgets.
 */
export const MESSAGE_FOOTER_CSS = `
@media (hover: hover) and (pointer: fine) {
  [data-message-block] > [data-message-footer] {
    opacity: 0;
    pointer-events: none;
  }
  [data-message-block]:hover > [data-message-footer],
  [data-message-block]:focus-within > [data-message-footer] {
    opacity: 1;
    pointer-events: auto;
  }
}
`;
