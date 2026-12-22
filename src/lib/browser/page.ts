/**
 * The scripts the browser tools run in a page (see lib/tools/browser): reading it, finding the
 * element a number stands for, and marking where the agent acts. They go to the page as text, so
 * the runtime below is plain JavaScript that leans on nothing from the app.
 */

const RUNTIME = String.raw`
const store = window.__clankerRefs || (window.__clankerRefs = { ids: new WeakMap(), els: new Map(), next: 1 });
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const WANTED = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';

const visible = (el) => {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none';
};
const walk = (root, out) => {
  for (const el of root.querySelectorAll('*')) {
    if (el.matches(WANTED) && visible(el)) out.push(el);
    if (el.shadowRoot) walk(el.shadowRoot, out);
  }
  return out;
};
const refOf = (el) => {
  let id = store.ids.get(el);
  if (!id) { id = store.next++; store.ids.set(el, id); store.els.set(id, el); }
  return id;
};
const byRef = (ref) => {
  const el = store.els.get(Number(ref));
  if (!el || !el.isConnected) throw new Error('There is no element [' + ref + '] on the page any more. Use the numbers from the latest snapshot.');
  return el;
};
const nameOf = (el) => {
  const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && document.getElementById(id)).filter(Boolean).map((n) => n.textContent).join(' ');
  const label = el.labels && el.labels.length ? el.labels[0].textContent : '';
  const button = el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type) ? el.value : '';
  const inner = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable ? '' : el.innerText;
  const img = el.querySelector && el.querySelector('img[alt]');
  return clip(el.getAttribute('aria-label') || labelled || label || button || inner || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || (img && img.alt) || el.getAttribute('name'), 90);
};
const roleOf = (el) => {
  const role = el.getAttribute('role');
  if (role) return role;
  if (el.tagName === 'A') return 'link';
  if (el.tagName === 'BUTTON' || el.tagName === 'SUMMARY') return 'button';
  if (el.tagName === 'SELECT') return 'select';
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return 'textbox';
  if (el.tagName === 'INPUT') return /^(button|submit|reset|image)$/.test(el.type) ? 'button' : el.type === 'text' ? 'textbox' : el.type;
  return 'clickable';
};
// autocomplete holds space-separated tokens ("current-password webauthn", "section-login cc-number").
const acTokens = (el) => (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).filter(Boolean);
/** A password or one-time-code field: the agent may fill it, but never shows what is in it. Sites
 * that offer a "show password" toggle flip type to text, so an element once seen as a password
 * stays one. */
const seenPw = store.seenPw || (store.seenPw = new WeakSet());
const secret = (el) => {
  if (!el || el.tagName !== 'INPUT') return false;
  if (seenPw.has(el)) return true;
  const pw = el.type === 'password' || acTokens(el).some((t) => t === 'one-time-code' || t === 'current-password' || t === 'new-password');
  if (pw) seenPw.add(el);
  return pw;
};
/** A payment-card field: only the user fills these in. */
const payment = (el) => !!el && el.tagName === 'INPUT' && acTokens(el).some((t) => t.indexOf('cc-') === 0);
const line = (el) => {
  let out = '[' + refOf(el) + '] ' + roleOf(el) + ' "' + nameOf(el) + '"';
  if (el.tagName === 'SELECT') out += ' selected="' + clip(el.selectedOptions[0] && el.selectedOptions[0].text, 40) + '" options: ' + clip(Array.from(el.options).map((o) => o.text).join(' | '), 200);
  else if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
    if (el.type === 'checkbox' || el.type === 'radio') out += el.checked ? ' (checked)' : '';
    else if (payment(el)) out += ' (only the user may fill this in)';
    else if (secret(el)) out += el.value ? ' (password or code, filled)' : ' (password or code, empty)';
    else if (el.value && roleOf(el) !== 'button') out += ' value="' + clip(el.value, 80) + '"';
  }
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') out += ' (disabled)';
  if (el.tagName === 'A') { const href = el.getAttribute('href') || ''; if (href && !/^(#|javascript:)/.test(href)) out += ' → ' + clip(href, 100); }
  const r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) out += ' (off screen)';
  return out;
};
/** The name of the button that submits the element's form, for judging what Enter would do. */
const submitName = (el) => {
  const form = el && el.form;
  if (!form) return '';
  const button = form.querySelector('button:not([type]),button[type=submit],input[type=submit],input[type=image]');
  return button ? nameOf(button) : '';
};
const deepActive = () => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return el;
};
const info = (el) => ({
  name: el ? nameOf(el) : '',
  role: el ? roleOf(el) : '',
  secret: secret(el),
  payment: payment(el),
  disabled: !!el && !!el.disabled,
  submits: submitName(el),
  button: !!el && (roleOf(el) === 'button' || el.type === 'submit'),
});

const api = {
  snapshot({ find, offset, limit }) {
    for (const [id, el] of store.els) if (!el.isConnected) store.els.delete(id);
    let elements = walk(document, []).map(line);
    if (find) { const f = String(find).toLowerCase(); elements = elements.filter((l) => l.toLowerCase().includes(f)); }
    const text = ((document.body && document.body.innerText) || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const from = Math.max(0, offset || 0);
    return {
      url: location.href,
      title: document.title,
      scroll: Math.round(scrollY),
      height: Math.round(document.documentElement.scrollHeight),
      viewport: [innerWidth, innerHeight],
      elements: elements.slice(0, 200),
      moreElements: Math.max(0, elements.length - 200),
      text: text.slice(from, from + limit),
      textFrom: from,
      textLength: text.length,
      frames: document.querySelectorAll('iframe').length,
    };
  },
  /** Scrolls an element into view and says where its middle is, and what's over it there. */
  locate({ ref }) {
    const el = byRef(ref);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) { const deeper = hit.shadowRoot.elementFromPoint(x, y); if (!deeper || deeper === hit) break; hit = deeper; }
    const own = !hit || el === hit || el.contains(hit) || hit.contains(el) || (el.labels && Array.from(el.labels).some((l) => l.contains(hit)));
    return { x, y, covered: own ? '' : roleOf(hit) + ' "' + clip(nameOf(hit) || hit.textContent, 60) + '"', ...info(el) };
  },
  at({ x, y }) {
    const hit = document.elementFromPoint(x, y);
    return info(hit && (hit.closest(WANTED) || hit));
  },
  focused() {
    const el = deepActive();
    return { ...info(el), maxLength: el && el.maxLength > 0 ? el.maxLength : 0 };
  },
  describe({ ref }) {
    const el = byRef(ref);
    return { ...info(el), tag: el.tagName, type: el.type || '', maxLength: el.maxLength > 0 ? el.maxLength : 0, editable: el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) };
  },
  /** Focuses a field with what's in it selected, so typing replaces it. */
  focus({ ref }) {
    const el = byRef(ref);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    el.focus();
    if (el.isContentEditable) getSelection().selectAllChildren(el);
    else if (el.select) el.select();
    return true;
  },
  /** Sets a value outright: dropdowns and pickers, and typing where trusted input isn't to be had. */
  set({ ref, text }) {
    const el = ref == null ? deepActive() : byRef(ref);
    if (!el) throw new Error('Nothing has the focus. Pass ref.');
    if (payment(el)) throw new Error('Only the user may fill in card details.');
    el.focus();
    if (el.tagName === 'SELECT') {
      const want = String(text).toLowerCase();
      const options = Array.from(el.options);
      const option = options.find((o) => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want) || options.find((o) => o.text.toLowerCase().includes(want));
      if (!option) throw new Error('No option "' + text + '". Options: ' + clip(options.map((o) => o.text).join(' | '), 300));
      el.value = option.value;
    } else if (el.isContentEditable) {
      el.textContent = text;
    } else {
      // The element's own setter, so frameworks that watch the value notice.
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  },
  // The stand-ins for trusted input on systems without the DevTools protocol.
  click({ ref, x, y }) {
    const el = ref != null ? byRef(ref) : document.elementFromPoint(x, y);
    if (!el) throw new Error('There is nothing at that point.');
    el.focus && el.focus();
    el.click();
    return true;
  },
  enter() {
    const el = deepActive();
    const init = { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true };
    if (el && el.dispatchEvent(new KeyboardEvent('keydown', init)) && el.form) el.form.requestSubmit();
    el && el.dispatchEvent(new KeyboardEvent('keyup', init));
    return true;
  },
  scroll({ ref, dx, dy }) {
    let el = ref != null ? byRef(ref) : null;
    while (el && !(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) el = el.parentElement;
    (el || window).scrollBy({ left: dx, top: dy, behavior: 'instant' });
    return true;
  },
  /** A ring where the agent is about to act, for whoever is watching. */
  mark({ x, y }) {
    const ring = document.createElement('div');
    ring.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;width:34px;height:34px;border-radius:50%;border:3px solid #7c6cff;background:rgba(124,108,255,.25);left:' + (x - 17) + 'px;top:' + (y - 17) + 'px';
    document.documentElement.appendChild(ring);
    ring.animate && ring.animate([{ transform: 'scale(1.6)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.3 }, { transform: 'scale(1)', opacity: 0 }], { duration: 900, fill: 'forwards' });
    setTimeout(() => ring.remove(), 900);
    return true;
  },
  size() {
    return { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight, scale: devicePixelRatio || 1 };
  },
};
`;

export type ElementInfo = {
  name: string;
  role: string;
  /** A password or one-time-code field: it may be filled, but its value is never shown. */
  secret: boolean;
  /** A payment-card field: only the user fills it in. */
  payment: boolean;
  disabled: boolean;
  /** The name of the button that submits its form. */
  submits: string;
  button: boolean;
};

export type Snapshot = {
  url: string;
  title: string;
  scroll: number;
  height: number;
  viewport: [number, number];
  elements: string[];
  moreElements: number;
  text: string;
  textFrom: number;
  textLength: number;
  frames: number;
};

/** A script calling one of the runtime's functions. It answers in JSON: {"ok": …} or {"error": …}. */
export function pageScript(fn: string, args: Record<string, unknown> = {}) {
  return `(() => { try { ${RUNTIME}\nreturn JSON.stringify({ ok: api[${JSON.stringify(fn)}](${JSON.stringify(args)}) }); } catch (e) { return JSON.stringify({ error: String((e && e.message) || e) }); } })()`;
}

/** What browser_eval returned for a pageScript: the value, or the page's error thrown. */
export function readAnswer<T>(raw: string): T {
  let value: unknown = JSON.parse(raw || 'null');
  if (typeof value === 'string') value = JSON.parse(value);
  const answer = value as { ok?: T; error?: string } | null;
  if (!answer) throw new Error('The page could not be read. It may still be loading, or be a file the browser shows itself.');
  if (answer.error) throw new Error(answer.error);
  return answer.ok as T;
}

/** A snapshot as the model reads it. */
export function formatSnapshot(s: Snapshot) {
  const end = s.textFrom + s.text.length;
  const more = end < s.textLength ? `\n[Text ${s.textFrom}–${end} of ${s.textLength}; browser_snapshot with text_offset ${end} reads on.]` : '';
  return [
    `${s.title || '(no title)'}\n${s.url}\nScrolled to ${s.scroll} of ${s.height}px, viewport ${s.viewport[0]}×${s.viewport[1]}.`,
    s.elements.length
      ? `Elements:\n${s.elements.join('\n')}${s.moreElements ? `\n[${s.moreElements} more; pass find to browser_snapshot to search them.]` : ''}`
      : 'No elements to act on were found.',
    s.text ? `Page text:\n${s.text}${more}` : 'The page shows no text.',
    s.frames ? `[The page has ${s.frames} frame(s) whose contents aren't listed. Use a screenshot and x, y for things inside them.]` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
