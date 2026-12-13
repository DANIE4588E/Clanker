/**
 * The script check_page loads first in the page it checks, before any of the page's own. It records
 * what goes wrong (uncaught errors, rejected promises, console errors, files that failed to load),
 * keeps the page quiet and harmless while it runs unseen (no sound, dialogs or vibration, and its
 * storage is put back afterwards), keeps animation frames coming in a WebView nobody is looking at,
 * then on `__clankerCheck.run(plan)` performs the agent's actions and reports back with screenshots.
 *
 * Plain ES2017 in a string: it runs inside the page, never in the app. No template literals inside.
 */
export function pageProbe(config: { id: string; page: string; temp: string; dir: string }) {
  return `(function(){
var CONFIG = ${JSON.stringify(config)};
if (window.__clankerCheck) return;
${PROBE_BODY}
})();`;
}

const PROBE_BODY = String.raw`
var started = Date.now();
var MAX_ERRORS = 25, MAX_LOGS = 40, MAX_LINE = 400;
var errors = [], errorIndex = {}, failed = [], failedIndex = {}, logs = [], dialogs = [];
var folder = location.href.replace(/[?#].*$/, '').replace(/[^\/]*$/, '');

function clip(s, n) { s = String(s); return s.length > n ? s.slice(0, n) + '…' : s; }
/** Page URLs as workspace paths, and the stand-in page as the real one. */
function rel(s) {
  s = String(s == null ? '' : s);
  if (folder) s = s.split(folder).join(CONFIG.dir);
  return s.split(CONFIG.temp).join(CONFIG.page);
}
/** file:line:column of the first stack frame, which knows script names that the event may not. */
function frameOf(stack) {
  var lines = String(stack || '').split('\n');
  for (var i = 0; i < lines.length; i++) {
    var m = /\(?((?:[a-z]+:\/\/|\/)?[^\s()]+):(\d+):(\d+)\)?\s*$/i.exec(lines[i]);
    if (m && /\bat\b|@/.test(lines[i])) return m[1] + ':' + m[2] + ':' + m[3];
  }
  return '';
}
function fmt(v) {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return v.stack ? String(v.stack) : String(v);
  try { var j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return String(v); }
}
function addError(kind, message, where, stack) {
  var key = kind + '|' + message + '|' + where;
  var known = errorIndex[key];
  if (known) { known.count++; return; }
  if (errors.length >= MAX_ERRORS) return;
  var entry = { kind: kind, message: clip(rel(message), MAX_LINE), where: rel(where || ''), stack: stack ? clip(rel(stack), 900) : '', count: 1, at: Date.now() - started };
  errorIndex[key] = entry;
  errors.push(entry);
}
function addLog(level, args) {
  var text = [];
  for (var i = 0; i < args.length; i++) text.push(fmt(args[i]));
  logs.push({ level: level, text: clip(rel(text.join(' ')), MAX_LINE), at: Date.now() - started });
  if (logs.length > MAX_LOGS) logs.shift();
}

// ---- what goes wrong -------------------------------------------------------------------------
window.addEventListener('error', function (e) {
  var t = e.target;
  if (t && t !== window && t.tagName) {
    // A script, stylesheet, image or other file that didn't load. These don't bubble, so this
    // listener is on the capture phase.
    var url = t.src || t.href || t.currentSrc || '';
    var key = t.tagName + '|' + url;
    if (!failedIndex[key]) {
      failedIndex[key] = 1;
      failed.push({ tag: t.tagName.toLowerCase(), url: rel(url) || '(no source)' });
    }
    return;
  }
  var stack = e.error && e.error.stack;
  var where = frameOf(stack) || (e.filename ? e.filename + ':' + e.lineno + ':' + e.colno : '');
  addError('uncaught', e.message || (e.error && e.error.message) || 'Script error', where, stack);
}, true);
window.addEventListener('unhandledrejection', function (e) {
  var r = e.reason;
  addError('unhandled rejection', r && r.message ? r.message : fmt(r), frameOf(r && r.stack), r && r.stack);
});
['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
  var original = console[level];
  console[level] = function () {
    addLog(level, arguments);
    if (level === 'error') {
      var first = arguments[0];
      addError('console.error', first && first.message ? first.message : [].map.call(arguments, fmt).join(' '), frameOf(first && first.stack), first && first.stack);
    }
    try { return original.apply(console, arguments); } catch (e) {}
  };
});
document.addEventListener('securitypolicyviolation', function (e) {
  addError('blocked by policy', e.violatedDirective + ' blocked ' + e.blockedURI, e.sourceFile ? e.sourceFile + ':' + e.lineNumber : '');
});

// ---- quiet and harmless ----------------------------------------------------------------------
window.alert = function (m) { dialogs.push('alert: ' + clip(m, 200)); };
window.confirm = function (m) { dialogs.push('confirm (answered OK): ' + clip(m, 200)); return true; };
window.prompt = function (m, d) { dialogs.push('prompt (answered with its default): ' + clip(m, 200)); return d == null ? '' : String(d); };
window.print = function () {};
window.open = function (u) { dialogs.push('window.open: ' + clip(rel(u), 200)); return null; };
try { navigator.vibrate = function () { return true; }; } catch (e) {}
['AudioContext', 'webkitAudioContext'].forEach(function (name) {
  var Ctx = window[name];
  if (!Ctx) return;
  var Muted = function (a) {
    var c = a === undefined ? new Ctx() : new Ctx(a);
    try {
      var gain = c.createGain();
      gain.gain.value = 0;
      gain.connect(c.destination);
      Object.defineProperty(c, 'destination', { value: gain });
    } catch (e) {}
    return c;
  };
  Muted.prototype = Ctx.prototype;
  window[name] = Muted;
});
if (window.HTMLMediaElement) {
  var play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { this.muted = true; return play.apply(this, arguments); };
}
// Storage goes back to how it was, so a check never changes the page the user sees.
var storage = {};
['localStorage', 'sessionStorage'].forEach(function (name) {
  try {
    var s = window[name], copy = {};
    for (var i = 0; i < s.length; i++) { var k = s.key(i); copy[k] = s.getItem(k); }
    storage[name] = copy;
  } catch (e) {}
});
function restoreStorage() {
  Object.keys(storage).forEach(function (name) {
    try {
      var s = window[name], copy = storage[name];
      s.clear();
      Object.keys(copy).forEach(function (k) { s.setItem(k, copy[k]); });
    } catch (e) {}
  });
}

// ---- animation in an unseen WebView ----------------------------------------------------------
// A WebView nobody sees may stop producing frames; each frame request also fires from a timer.
(function () {
  var raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
  if (!raf) return;
  var seq = 0, live = {};
  window.requestAnimationFrame = function (cb) {
    var id = ++seq, timer = 0, nativeId = 0, done = false;
    var fire = function (t) {
      if (done) return;
      done = true;
      delete live[id];
      clearTimeout(timer);
      cb(typeof t === 'number' ? t : performance.now());
    };
    nativeId = raf.call(window, fire);
    timer = setTimeout(function () { fire(performance.now()); }, 50);
    live[id] = function () { done = true; caf.call(window, nativeId); clearTimeout(timer); };
    return id;
  };
  window.cancelAnimationFrame = function (id) { var stop = live[id]; if (stop) { delete live[id]; stop(); } };
})();
// WebGL canvases keep their last frame, so screenshots see it.
(function () {
  var getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (/webgl/i.test(String(type))) attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });
    return getContext.call(this, type, attrs);
  };
})();

// ---- actions ---------------------------------------------------------------------------------
var KEYS = {
  enter: ['Enter', 'Enter', 13], space: [' ', 'Space', 32], ' ': [' ', 'Space', 32], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  tab: ['Tab', 'Tab', 9], backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46],
  arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
  up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40], left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39],
  shift: ['Shift', 'ShiftLeft', 16], control: ['Control', 'ControlLeft', 17], ctrl: ['Control', 'ControlLeft', 17], alt: ['Alt', 'AltLeft', 18],
  home: ['Home', 'Home', 36], end: ['End', 'End', 35], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34]
};
function keyInfo(name) {
  var s = String(name);
  var known = KEYS[s.toLowerCase()];
  if (known) return known;
  if (/^Key[A-Z]$/.test(s)) return [s.charAt(3).toLowerCase(), s, s.charCodeAt(3)];
  if (/^Digit[0-9]$/.test(s)) return [s.charAt(5), s, s.charCodeAt(5)];
  if (/^F([1-9]|1[0-2])$/i.test(s)) return [s.toUpperCase(), s.toUpperCase(), 111 + Number(s.slice(1))];
  if (s.length === 1) {
    var upper = s.toUpperCase();
    if (/[A-Z]/.test(upper)) return [s, 'Key' + upper, upper.charCodeAt(0)];
    if (/[0-9]/.test(s)) return [s, 'Digit' + s, s.charCodeAt(0)];
    return [s, '', s.charCodeAt(0)];
  }
  return [s, s, 0];
}
function keyEvent(type, info, target) {
  var e = new KeyboardEvent(type, { key: info[0], code: info[1], bubbles: true, cancelable: true, composed: true });
  try {
    Object.defineProperty(e, 'keyCode', { get: function () { return info[2]; } });
    Object.defineProperty(e, 'which', { get: function () { return info[2]; } });
  } catch (err) {}
  return target.dispatchEvent(e);
}
function keyTarget() {
  var a = document.activeElement;
  return a && a !== document.body ? a : document.body || document.documentElement;
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function press(name, hold) {
  var info = keyInfo(name), target = keyTarget();
  var go = keyEvent('keydown', info, target);
  if (go && info[0].length === 1) keyEvent('keypress', info, target);
  await sleep(hold);
  keyEvent('keyup', info, target);
}
function pointAt(x, y) {
  return document.elementFromPoint(x, y) || document.body || document.documentElement;
}
function mouse(type, el, x, y, buttons) {
  var init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: buttons, view: window };
  return el.dispatchEvent(new MouseEvent(type, init));
}
function pointer(type, el, x, y, buttons) {
  if (!window.PointerEvent) return true;
  var init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: buttons, pointerId: 1, pointerType: 'touch', isPrimary: true, width: 1, height: 1, pressure: buttons ? 0.5 : 0 };
  return el.dispatchEvent(new PointerEvent(type, init));
}
function touch(type, el, x, y) {
  if (!window.TouchEvent || !window.Touch) return true;
  try {
    var t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y, screenX: x, screenY: y, pageX: x + scrollX, pageY: y + scrollY, radiusX: 1, radiusY: 1, force: 0.5 });
    var active = type === 'touchend' ? [] : [t];
    return el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: active, targetTouches: active, changedTouches: [t] }));
  } catch (e) { return true; }
}
/** A tap as a phone delivers it: pointer and touch events, then mouse events and a click unless a touch handler cancelled them. */
async function tap(x, y, hold) {
  var el = pointAt(x, y);
  pointer('pointerdown', el, x, y, 1);
  var a = touch('touchstart', el, x, y);
  if (el.focus) { try { el.focus({ preventScroll: true }); } catch (e) {} }
  await sleep(hold);
  pointer('pointerup', el, x, y, 0);
  var b = touch('touchend', el, x, y);
  if (a && b) {
    mouse('mousedown', el, x, y, 1);
    mouse('mouseup', el, x, y, 0);
    mouse('click', el, x, y, 0);
  }
  return el;
}
function describeEl(el) {
  if (!el || !el.tagName) return 'nothing';
  var s = el.tagName.toLowerCase();
  if (el.id) s += '#' + el.id;
  else if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
  var text = (el.innerText || el.value || '').trim().replace(/\s+/g, ' ');
  if (text) s += ' "' + clip(text, 40) + '"';
  return s;
}
function typeText(text) {
  var el = document.activeElement;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) {
    for (var i = 0; i < text.length; i++) keyEvent('keydown', keyInfo(text.charAt(i)), el);
    if (el.isContentEditable) el.textContent += text;
    else {
      var setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (setter && setter.set) setter.set.call(el, el.value + text); else el.value += text;
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'into ' + describeEl(el);
  }
  for (var j = 0; j < text.length; j++) {
    var info = keyInfo(text.charAt(j)), t = keyTarget();
    keyEvent('keydown', info, t); keyEvent('keypress', info, t); keyEvent('keyup', info, t);
  }
  return 'as key presses (nothing editable had focus)';
}

// ---- looking at the page ---------------------------------------------------------------------
function hex(r, g, b) { return '#' + [r, g, b].map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join(''); }
function canvasReport(c) {
  var r = c.getBoundingClientRect();
  var out = { name: describeEl(c), width: c.width, height: c.height, shown: Math.round(r.width) + '×' + Math.round(r.height) + ' at ' + Math.round(r.left) + ',' + Math.round(r.top) };
  if (!c.width || !c.height) { out.note = 'has no size'; return out; }
  if (r.width < 1 || r.height < 1) out.note = 'is not visible on the page';
  try {
    var s = document.createElement('canvas');
    s.width = 48; s.height = 48;
    var g = s.getContext('2d');
    g.drawImage(c, 0, 0, 48, 48);
    var d = g.getImageData(0, 0, 48, 48).data, counts = {}, top = 0, topKey = '', distinct = 0, clear = 0;
    for (var i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 8) { clear++; continue; }
      var key = (d[i] >> 3) + ',' + (d[i + 1] >> 3) + ',' + (d[i + 2] >> 3);
      if (!counts[key]) { counts[key] = 0; distinct++; }
      if (++counts[key] > top) { top = counts[key]; topKey = key; }
    }
    var total = d.length / 4;
    if (clear === total) out.content = 'fully transparent: nothing has been drawn';
    else {
      var parts = topKey.split(',').map(function (v) { return Number(v) * 8; });
      var share = Math.round(100 * top / total), clearShare = Math.round(100 * clear / total);
      var desc = [];
      if (clear) desc.push(clearShare + '% transparent (nothing drawn there)');
      desc.push(distinct + ' distinct colour' + (distinct === 1 ? '' : 's') + ', the most common (' + hex(parts[0], parts[1], parts[2]) + ') covering ' + share + '%');
      out.content = desc.join('; ');
      if (Math.max(share, clearShare) >= 95 || distinct <= 2) out.content += ': looks blank or nearly blank';
    }
  } catch (e) {
    out.content = 'could not be read (' + clip(e.message || e, 120) + ')';
  }
  return out;
}

var SKIP = { SCRIPT: 1, NOSCRIPT: 1, STYLE: 1, LINK: 1, META: 1, TITLE: 1, TEMPLATE: 1, BASE: 1 };
var cloned = 0;
function inlineStyle(src, dst) {
  var cs = getComputedStyle(src), s = '';
  for (var i = 0; i < cs.length; i++) {
    var p = cs[i];
    s += p + ':' + cs.getPropertyValue(p) + ';';
  }
  dst.setAttribute('style', s);
}
function cloneForShot(node) {
  if (node.nodeType === 3) return document.createTextNode(node.nodeValue);
  if (node.nodeType !== 1 || SKIP[node.tagName]) return null;
  if (++cloned > 3000) throw new Error('too many elements');
  var tag = node.tagName, copy;
  if (tag === 'CANVAS') {
    copy = document.createElement('img');
    copy.setAttribute('src', node.toDataURL());
  } else if (tag === 'IMG') {
    copy = document.createElement('img');
    try {
      var c = document.createElement('canvas');
      c.width = node.naturalWidth || 1; c.height = node.naturalHeight || 1;
      c.getContext('2d').drawImage(node, 0, 0);
      copy.setAttribute('src', c.toDataURL());
    } catch (e) {}
  } else if (tag === 'IFRAME' || tag === 'VIDEO' || tag === 'OBJECT' || tag === 'EMBED') {
    copy = document.createElement('div');
  } else {
    copy = node.cloneNode(false);
    for (var a = copy.attributes.length - 1; a >= 0; a--) {
      if (/^on/i.test(copy.attributes[a].name)) copy.removeAttribute(copy.attributes[a].name);
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA') copy.setAttribute('value', node.value);
    if (tag === 'INPUT' && (node.type === 'checkbox' || node.type === 'radio') && node.checked) copy.setAttribute('checked', '');
    if (tag === 'SELECT') copy.setAttribute('data-value', node.value);
  }
  inlineStyle(node, copy);
  if (tag === 'TEXTAREA') copy.textContent = node.value;
  else if (tag !== 'CANVAS' && tag !== 'IMG' && tag !== 'IFRAME' && tag !== 'VIDEO') {
    for (var k = node.firstChild; k; k = k.nextSibling) {
      var child = cloneForShot(k);
      if (child) copy.appendChild(child);
    }
  }
  return copy;
}
function loadImage(src) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    img.onload = function () { resolve(img); };
    img.onerror = function () { reject(new Error('the page snapshot did not render')); };
    img.src = src;
  });
}
/** The whole visible page as the user would see it, drawn through an SVG foreignObject. */
async function pageShot(w, h, scale) {
  cloned = 0;
  var root = cloneForShot(document.documentElement);
  var st = root.getAttribute('style') || '';
  root.setAttribute('style', st + 'margin-top:' + (-scrollY) + 'px;margin-left:' + (-scrollX) + 'px;');
  var xml = new XMLSerializer().serializeToString(root);
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><foreignObject x="0" y="0" width="100%" height="100%">' + xml + '</foreignObject></svg>';
  var img = await loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
  var out = document.createElement('canvas');
  out.width = Math.round(w * scale); out.height = Math.round(h * scale);
  var g = out.getContext('2d');
  g.fillStyle = pageBackground();
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(img, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.8);
}
/** What fills the screen behind the page: the root's background, or the body's, which browsers spread to the whole screen. */
function pageBackground() {
  var none = function (c) { return !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c); };
  var root = getComputedStyle(document.documentElement).backgroundColor;
  if (!none(root)) return root;
  var body = document.body ? getComputedStyle(document.body).backgroundColor : '';
  return none(body) ? '#ffffff' : body;
}
/** Fallback: the page's background with its canvases and images drawn where they are. */
function compositeShot(w, h, scale) {
  var out = document.createElement('canvas');
  out.width = Math.round(w * scale); out.height = Math.round(h * scale);
  var g = out.getContext('2d');
  g.fillStyle = pageBackground();
  g.fillRect(0, 0, out.width, out.height);
  g.scale(scale, scale);
  var els = document.querySelectorAll('canvas, img, video');
  for (var i = 0; i < els.length; i++) {
    var r = els[i].getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.right < 0 || r.top > h || r.left > w) continue;
    try {
      g.drawImage(els[i], r.left, r.top, r.width, r.height);
      out.toDataURL();
    } catch (e) {
      // Drawing it made the screenshot unreadable (a cross-origin picture): start again without it.
      return null;
    }
  }
  return out.toDataURL('image/jpeg', 0.8);
}
async function screenshot(maxEdge) {
  var w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
  var scale = Math.min(1, maxEdge / Math.max(w, h));
  var size = { w: Math.round(w * scale), h: Math.round(h * scale) };
  try { return { data: await pageShot(w, h, scale), kind: 'page', w: size.w, h: size.h }; } catch (e) {}
  var c = compositeShot(w, h, scale);
  return c ? { data: c, kind: 'canvases and images only', w: size.w, h: size.h } : null;
}

function visibleText() {
  var t = (document.body && document.body.innerText) || '';
  return clip(t.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim(), 1500);
}

async function evaluate(code) {
  var value = (0, eval)(code);
  if (value && typeof value.then === 'function') value = await value;
  if (value === undefined) return 'undefined';
  if (typeof value === 'function') return 'function ' + (value.name || '(anonymous)');
  if (value instanceof Element) return describeEl(value);
  return clip(fmt(value), 2000);
}

async function run(plan) {
  var shots = [], steps = [];
  var maxEdge = plan.max_edge || 800;
  var deadline = Date.now() + (plan.budget_ms || 40000);
  await sleep(plan.wait_ms || 0);
  var actions = plan.actions || [];
  for (var i = 0; i < actions.length; i++) {
    var a = actions[i] || {}, label = '', result = 'done';
    if (Date.now() > deadline) { steps.push({ label: 'stopped here', result: 'the check ran out of time' }); break; }
    try {
      if (a.wait != null) {
        var ms = Math.min(Math.max(0, Number(a.wait) || 0), 10000);
        label = 'wait ' + ms + ' ms';
        await sleep(ms);
      } else if (a.key != null) {
        var hold = Math.min(Math.max(16, Number(a.hold_ms) || 80), 5000);
        label = 'key ' + a.key + (a.hold_ms ? ' held ' + hold + ' ms' : '');
        await press(a.key, hold);
      } else if (a.tap != null || a.click != null) {
        var x, y, el;
        if (a.click != null && typeof a.click === 'string') {
          label = 'click ' + a.click;
          el = document.querySelector(a.click);
          if (!el) throw new Error('nothing matches ' + a.click);
          if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' });
          var r = el.getBoundingClientRect();
          x = r.left + r.width / 2; y = r.top + r.height / 2;
        } else {
          var p = a.tap != null ? a.tap : a.click;
          x = Number(p[0]); y = Number(p[1]);
          if (!isFinite(x) || !isFinite(y)) throw new Error('tap needs [x, y]');
          label = 'tap ' + Math.round(x) + ',' + Math.round(y);
        }
        var hit = await tap(x, y, Math.min(Math.max(16, Number(a.hold_ms) || 60), 5000));
        result = 'hit ' + describeEl(hit);
      } else if (a.type != null) {
        label = 'type "' + clip(a.type, 40) + '"';
        result = 'typed ' + typeText(String(a.type));
      } else if (a.eval != null) {
        label = 'eval ' + clip(String(a.eval).replace(/\s+/g, ' '), 80);
        result = '→ ' + (await evaluate(String(a.eval)));
      } else if (a.screenshot) {
        label = 'screenshot';
        var s = await screenshot(maxEdge);
        if (s) { shots.push({ data: s.data, kind: s.kind, after: i + 1, w: s.w, h: s.h }); result = 'taken (#' + shots.length + ')'; }
        else result = 'could not be taken';
      } else {
        label = clip(JSON.stringify(a), 80);
        throw new Error('unknown action');
      }
    } catch (e) {
      result = 'failed: ' + clip(e && e.message ? e.message : e, 300);
    }
    steps.push({ label: label, result: result });
  }
  if (plan.screenshot !== false) {
    var last = await screenshot(maxEdge);
    if (last) shots.push({ data: last.data, kind: last.kind, after: actions.length, w: last.w, h: last.h });
  }
  var canvases = [].slice.call(document.querySelectorAll('canvas'), 0, 6).map(canvasReport);
  var report = {
    type: 'report',
    id: CONFIG.id,
    ms: Date.now() - started,
    title: document.title,
    viewport: innerWidth + '×' + innerHeight,
    metaViewport: !!document.querySelector('meta[name="viewport" i]'),
    scroll: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
    errors: errors,
    failed: failed,
    logs: logs,
    dialogs: dialogs,
    steps: steps,
    canvases: canvases,
    text: visibleText(),
    shots: shots
  };
  restoreStorage();
  window.ReactNativeWebView.postMessage(JSON.stringify(report));
}

window.__clankerCheck = {
  run: function (plan) {
    run(plan).catch(function (e) {
      restoreStorage();
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'report', id: CONFIG.id, fatal: String(e && e.stack || e), errors: errors, failed: failed, logs: logs }));
    });
  }
};
`;
