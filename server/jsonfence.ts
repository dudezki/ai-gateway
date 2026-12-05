// JSON mode clean-up. Some providers (Ollama Cloud, verified December 2026) accept `response_format` but
// still wrap the JSON in a markdown fence (```json … ```), which breaks clients that parse the content.
// When a client asks for JSON mode, the gateway removes that fence. Nothing else in the content changes.

const FENCED = /^\s*```[A-Za-z]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/;

export function wantsJson(body: Record<string, unknown>) {
  const format = body.response_format as { type?: unknown } | undefined;
  return format?.type === 'json_object' || format?.type === 'json_schema';
}

// Whole replies: unwrap only when what is inside the fence is valid JSON.
export function stripJsonFence(text: string) {
  const match = text.match(FENCED);
  if (!match) return text;
  const inner = match[1].trim();
  try { JSON.parse(inner); return inner; } catch { return text; }
}

// Streamed replies arrive in pieces, so the opening fence is held until it can be recognised, and trailing
// whitespace and backticks are held until more text shows they were not the closing fence.
export class FenceStripper {
  private state: 'start' | 'fenced' | 'plain' = 'start';
  private held = '';

  push(text: string): string {
    if (this.state === 'plain') return text;
    if (this.state === 'fenced') return this.inside(text);
    this.held += text;
    const open = this.held.match(/^\s*```[A-Za-z]*[ \t]*\r?\n/);
    if (open) {
      this.state = 'fenced';
      const rest = this.held.slice(open[0].length);
      this.held = '';
      return this.inside(rest);
    }
    // Still possibly the start of a fence, such as "``" or "```js": wait for more.
    if (this.held.length < 32 && /^\s*(`{1,3}[A-Za-z]*[ \t]*)?$/.test(this.held)) return '';
    this.state = 'plain';
    const out = this.held;
    this.held = '';
    return out;
  }

  private inside(text: string) {
    const all = this.held + text;
    const tail = all.match(/[\s`]*$/)![0];
    this.held = tail;
    return all.slice(0, all.length - tail.length);
  }

  // The rest, at the end of the reply: everything held, minus a closing fence.
  end(): string {
    const out = this.state === 'fenced' ? this.held.replace(/\s*```\s*$/, '') : this.held;
    this.held = '';
    return out;
  }
}
