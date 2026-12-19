import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(name, imports = {}) {
  const src = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8');
  const exports = {};
  const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  new Function('exports', 'require', outputText)(exports, key => imports[key]);
  return exports;
}
class Entry {
  constructor(parent, name) { this.uri = `${parent.uri ?? parent}/${encodeURIComponent(name)}`; }
  copySync(dest) { dest.source = this.uri; }
}
const { prepareAttachment, attachmentDevicePath } = load('attachments', {
  'expo-file-system': { Directory: Entry, File: Entry, Paths: { document: 'file:///C:/App%20Data' } },
  './workspace': { workspaceFilesChanged() {} },
});
const { buildWire } = load('context');
const image = { type: 'image', file: 'id.jpg', mimeType: 'image/jpeg' };
const pdf = { type: 'file', name: 'ü 1.pdf', file: 'id-ü 1.pdf', mimeType: 'application/pdf' };
const text = { type: 'file', name: 'notes.txt', text: 'inline notes', mimeType: 'text/plain' };

test('linked uploads and edits never touch the project or keep stale paths', () => {
  const accesses = [];
  const ws = new Proxy({ external: true }, { get(target, key) {
    if (key !== 'external') accesses.push(key);
    return target[key];
  } });
  for (const part of [image, pdf, text]) {
    assert.deepEqual(prepareAttachment(ws, part), part);
    assert.deepEqual(prepareAttachment(ws, { ...part, path: 'existing' }), part);
  }
  assert.deepEqual(accesses, []);
});

test('managed workspace still gets a working copy and reuses it on edits', () => {
  const dest = {};
  const ws = { external: false, ensure() {}, freePath: name => name, fileAt: () => dest };
  const part = prepareAttachment(ws, image);
  assert.equal(part.path, 'photo.jpg');
  assert.match(dest.source, /attachments\/id.jpg$/);
  dest.exists = true;
  assert.equal(prepareAttachment(ws, part), part);
});

test('agent receives inline content and can read chat-only files without native PDF input', async () => {
  const attachmentPath = file => attachmentDevicePath('desktop', file);
  const [msg] = await buildWire([{ kind: 'user', text: '', message: { content: [image, pdf, text] } }], [], {
    endpointType: 'ollama', withTools: true, readBase64: async () => 'imagebytes', attachmentPath,
  });
  assert.equal(msg.images[0].base64, 'imagebytes');
  assert.match(msg.text, /inline notes/);
  assert.ok(msg.text.includes('desktop:C:/App Data/attachments/id-ü 1.pdf'));
  assert.ok(msg.text.includes('desktop:C:/App Data/attachments/id.jpg'));
  assert.doesNotMatch(msg.text, /saved in the workspace/);
  assert.equal(attachmentPath('../outside.pdf'), undefined);
});
