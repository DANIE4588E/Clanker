import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { messageText, type Conversation, type Message } from '@/store/chats';
import { attachmentUri, sanitize } from './attachments';
import type { AttachmentPart, ToolPart } from './providers';
import { describeCall } from './tools/describe';
import { withoutNotes } from './notes';
import { splitQuotes } from './quotes';

const dir = new Directory(Paths.cache, 'share');

/** A fresh file in the share folder, named for the person it is shown to. */
export function shareFile(name: string) {
  if (!dir.exists) dir.create({ intermediates: true });
  const file = new File(dir, sanitize(name));
  if (file.exists) file.delete();
  return file;
}

function attachmentName(part: AttachmentPart) {
  return part.type === 'image' ? `image${part.file.match(/\.[^./]+$/)?.[0] ?? '.jpg'}` : part.name;
}

/** A fenced code block around the text, its fence longer than any run of backticks inside it. */
function fenced(text: string, lang = '') {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  return [`${fence}${lang}`, text.replace(/\n+$/, ''), fence];
}

const STATUS: Partial<Record<ToolPart['status'], string>> = { running: ' (still running)', error: ' (failed)' };

/** A tool call as Markdown: its label, what the model passed and what came back. */
function toolMarkdown(t: ToolPart) {
  const out = [`**🔧 ${describeCall(t.name, t.input)}**${STATUS[t.status] ?? ''} · \`${t.name}\``, ''];
  if (Object.keys(t.input).length) out.push(...fenced(JSON.stringify(t.input, null, 2), 'json'), '');
  if (t.output != null && t.output !== '') out.push('Result:', '', ...fenced(t.output), '');
  if (t.background) {
    out.push(`Background job ${t.background.job}: ${t.background.status}`, '');
    if (t.background.output) out.push(...fenced(t.background.output), '');
  }
  for (const img of t.images ?? []) out.push(`📎 ${attachmentName(img)}`);
  if (t.images?.length) out.push('');
  if (t.files?.length) out.push('Files: ' + t.files.map((f) => `\`${f}\``).join(', '), '');
  if (t.sources?.length) {
    out.push('Sources:', ...t.sources.map((s) => `- [${(s.title || s.url).replace(/[[\]]/g, '')}](${s.url})`), '');
  }
  return out;
}

/** A stretch of thinking, quoted so it reads apart from the reply. */
function thoughtMarkdown(text: string) {
  return ['> 💭 **Thinking**', '>', ...text.split('\n').map((l) => (l ? `> ${l}` : '>')), ''];
}

/** An assistant reply's parts in the order they streamed: thinking, tool calls and text. */
function replyMarkdown(m: Message) {
  const out: string[] = [];
  let text = '';
  const flushText = () => {
    const t = withoutNotes(text).trim();
    if (t) out.push(t, '');
    text = '';
  };
  for (const p of m.content) {
    if (p.type === 'text') {
      text += p.text;
      continue;
    }
    flushText();
    if (p.type === 'thought') {
      if (p.text.trim()) out.push(...thoughtMarkdown(p.text.trim()));
    } else if (p.type === 'tool') {
      if (p.status !== 'writing') out.push(...toolMarkdown(p));
    } else {
      out.push(`📎 ${attachmentName(p)}`, '');
    }
  }
  flushText();
  if (m.error) out.push(`> ⚠️ ${m.error.replace(/\n/g, ' ')}`, '');
  return out;
}

/** The chat as Markdown: what was said, with attachments named, thinking quoted and tool calls with their results. */
export function chatMarkdown(c: Conversation) {
  const out = [`# ${c.title}`, ''];
  for (const m of c.messages) {
    if (m.role === 'user') {
      const { quotes, text } = splitQuotes(messageText(m).trim());
      const attached = m.content.filter((p): p is AttachmentPart => p.type === 'image' || p.type === 'file');
      if (!text && !attached.length && !quotes.length) continue;
      out.push('## You', '');
      for (const q of quotes) out.push(...q.split('\n').map((l) => `> ${l}`), '');
      for (const a of attached) out.push(`📎 ${attachmentName(a)}`);
      if (attached.length) out.push('');
      if (text) out.push(text, '');
    } else {
      const reply = replyMarkdown(m);
      if (!reply.length) continue;
      out.push(`## ${m.model ?? 'Assistant'}`, '', ...reply);
    }
  }
  return out.join('\n').trimEnd() + '\n';
}

/** Shows the share sheet for the chat, as a Markdown file. */
export async function shareChat(c: Conversation) {
  const file = shareFile(`${c.title.trim() || 'Chat'}.md`);
  file.writeSync(chatMarkdown(c));
  await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', dialogTitle: c.title, UTI: 'net.daringfireball.markdown' });
}

export type Upload = { key: string; part: AttachmentPart; name: string; messageId: string; at: number };

/** The files and images the user attached to the chat's messages, newest first. */
export function chatUploads(c: Conversation): Upload[] {
  const out: Upload[] = [];
  for (const m of c.messages) {
    if (m.role !== 'user') continue;
    m.content.forEach((p, i) => {
      if ((p.type !== 'image' && p.type !== 'file') || (p.type === 'file' && p.uploading)) return;
      out.push({ key: `${m.id}:${i}`, part: p, name: attachmentName(p), messageId: m.id, at: m.createdAt });
    });
  }
  return out.reverse();
}

/** The upload as a file on disk: its stored copy, or its inlined text written out under its name. */
export function uploadFile(u: Upload) {
  const stored = u.part.file ? new File(attachmentUri(u.part.file)) : null;
  if (stored?.exists) return stored;
  if (u.part.type === 'file' && u.part.text != null) {
    const file = shareFile(u.name);
    file.writeSync(u.part.text);
    return file;
  }
  throw new Error(`"${u.name}" is no longer on this device.`);
}

export async function shareUpload(u: Upload) {
  const file = uploadFile(u);
  await Sharing.shareAsync(file.uri, { mimeType: u.part.mimeType || undefined, dialogTitle: u.name });
}

/** Opens the upload in the system previewer, or the share sheet when nothing can preview it. */
export async function openUpload(u: Upload) {
  const file = uploadFile(u);
  try {
    if (await file.canPreview()) return await file.preview({ title: u.name });
  } catch {
    // No previewer for the type (on Android, say); sharing still lets the user pick an app.
  }
  await Sharing.shareAsync(file.uri, { mimeType: u.part.mimeType || undefined, dialogTitle: u.name });
}
