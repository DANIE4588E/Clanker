// Minimal CDP driver for headless Edge: node cdp.mjs <test.mjs>
// The test exports default async ({ send, evaluate, shot, mouse, drag, sleep, logs }) => {}
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const port = 9333;
const profile = mkdtempSync(join(tmpdir(), 'edgeprof-'));
const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1400,1000', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.some(t => t.type === 'page')) break; } catch {} await sleep(200); }
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const listeners = [];
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else listeners.forEach((l) => l(m)); });
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800)); return r.result.value; };
const shot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(r.data, 'base64')); };
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
const drag = async (x1, y1, x2, y2, steps = 12) => { await mouse('mouseMoved', x1, y1, { button: 'none' }); await mouse('mousePressed', x1, y1); for (let s = 1; s <= steps; s++) { await mouse('mouseMoved', x1 + (x2 - x1) * s / steps, y1 + (y2 - y1) * s / steps, { buttons: 1 }); await sleep(16); } await mouse('mouseReleased', x2, y2); };
await send('Page.enable'); await send('Runtime.enable');
const logs = []; listeners.push((m) => { if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' ')); if (m.method === 'Runtime.exceptionThrown') logs.push('EXC: ' + JSON.stringify(m.params.exceptionDetails).slice(0, 500)); });
const script = (await import('file:///' + process.argv[2].replace(/\\/g, '/'))).default;
try { await script({ send, evaluate, shot, mouse, drag, sleep, logs }); } catch (e) { console.log('ERROR', e.message); }
ws.close(); proc.kill();
// Piped stdout on Windows is async: give it time to flush before exiting.
setTimeout(() => process.exit(0), 300);
