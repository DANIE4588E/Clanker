/**
 * Going on after a response that reached the output token limit while the model was still thinking.
 * Unfinished thinking isn't part of the history (Anthropic only takes back finished, signed blocks),
 * so asking again as things stand would start the same long think over. The thoughts go along with
 * the next request instead, with word to start on the work.
 */

/** How many times in a row a response cut off mid-thinking is followed by another try. */
export const THINKING_RETRIES = 2;

/** Ends thinking written inline that was cut off, so what comes next isn't read as part of it. */
export const CLOSE_THINKING = '\n</think>\n\n';

// The end of the thinking matters most: that's where its decisions are.
const MAX_CARRIED = 40_000;

/** Follows one response as it streams, to tell whether it ended while the model was thinking. */
export class ThinkingWatch {
  private text = '';
  private thoughts = '';
  private thinking = false;

  onToken(token: string) {
    this.text += token;
    if (token.trim()) this.thinking = false;
  }

  onReasoning(token: string) {
    this.thoughts += token;
    this.thinking = true;
  }

  /** The response ended inside a <think> block in its text. */
  get inline() {
    return this.text.lastIndexOf('<think>') > this.text.lastIndexOf('</think>');
  }

  /**
   * What the model had thought, for a response that ended before it got from thinking to writing.
   * Empty when the provider doesn't show thinking; undefined when it ended while writing.
   */
  unfinished(): string | undefined {
    if (this.inline) return this.thoughts + this.text.slice(this.text.lastIndexOf('<think>') + '<think>'.length);
    return this.thinking || !this.text.trim() ? this.thoughts : undefined;
  }
}

/** The request that goes with the next try, from the app rather than the user. */
export function continueThinking(thoughts: string) {
  const text = thoughts.trim();
  const kept = text.length > MAX_CARRIED ? `[…]\n${text.slice(-MAX_CARRIED)}` : text;
  return (
    '[Your last response reached the output token limit while you were still thinking, so nothing after your thinking was ' +
    'written or run. Carry on from there: keep further thinking short, and start on the answer or the next tool call now. ' +
    'Split big files or long output over several calls.' +
    (kept
      ? ' Your thinking so far is below. You will only see it this once, so write down any part of the plan you still need.]\n' +
        `<unfinished_thinking>\n${kept}\n</unfinished_thinking>`
      : ']')
  );
}
