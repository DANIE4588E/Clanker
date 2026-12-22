import type { Message } from '@/store/chats';

const EMPTY: Message[] = [];

/** Only the live bubble needs a new snapshot when the same reply grows. Earlier messages
 * can still change independently (for example, when a background job finishes). */
function sameRows(rows: Message[], next: Message[]): boolean {
  if (rows.length !== next.length) return false;
  const last = rows.at(-1);
  const tail = next.at(-1);
  if (last?.role !== 'assistant' || last.status !== 'streaming' ||
      tail?.id !== last.id || tail.role !== last.role || tail.status !== last.status) return false;
  for (let i = 0; i < rows.length - 1; i++) {
    if (rows[i] !== next[i]) return false;
  }
  return true;
}

/** One cache per mounted chat. Zustand may read the same store snapshot several times. */
export function createMessageRows() {
  let seen = EMPTY;
  let rows = EMPTY;
  return (messages: Message[] = EMPTY) => {
    if (messages !== seen) {
      seen = messages;
      if (!sameRows(rows, messages)) rows = messages;
    }
    return rows;
  };
}

/**
 * What a bubble shows of its message: the live one as the reply grows, or, while the screen is
 * covered (`paused`), the last one it showed. One per bubble.
 */
export function createLiveMessage() {
  let from: Message | undefined;
  let shown: Message | undefined;
  return (row: Message, tail: Message | undefined, paused: boolean): Message => {
    // A changed row (the reply ended, say) is always taken in.
    if (!paused || !shown || from !== row) {
      from = row;
      shown = liveMessage(row, tail);
    }
    return shown;
  };
}

/** Outgoing placeholders aren't in the store. Never substitute an unrelated reply. */
export function liveMessage(row: Message, tail?: Message): Message {
  return row.role === 'assistant' && row.status === 'streaming' && tail?.id === row.id ? tail : row;
}
