import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const ts = createRequire(path.join(root, 'package.json'))('typescript');

/**
 * The desktop app's expo-web-browser (src/platform/web/expo-web-browser.ts) and the sign-in state
 * behind its Cancel button, with the desktop host replaced by `host`: an object of handlers keyed by
 * the local route, recording every call.
 */
function load(file, stubs) {
  const source = readFileSync(path.join(root, file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports,process){${code}\n})`, { filename: file })(
    (name) => {
      if (name in stubs) return stubs[name];
      throw new Error(`unexpected import ${name} from ${file}`);
    },
    module,
    module.exports,
    { env: {} }
  );
  return module.exports;
}

const STATE = 'STATE123';
const AUTHORIZE = `https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=${STATE}&redirect_uri=x`;
const REDIRECT = 'com.googleusercontent.apps.abc:/oauth2redirect';
const LINK = `${REDIRECT}?code=the-code&state=${STATE}`;

function setup({ host = {}, desktop = { os: 'windows' } } = {}) {
  const calls = [];
  // The real module, with only React's hook stood in for (it's called outside a component here).
  const browserSignIn = load('src/lib/plugins/browserSignIn.ts', {
    react: { useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() },
  });
  const localJson = async (route, body = {}) => {
    calls.push({ route, ...body });
    const handler = host[route];
    if (!handler) throw new Error(`unexpected call ${route}`);
    return handler(body, calls);
  };
  const web = load('src/platform/web/expo-web-browser.ts', {
    '../../lib/plugins/browserSignIn': browserSignIn,
    '../desktop': { desktopConfig: () => desktop, localJson },
  });
  return { web, calls, browserSignIn };
}

/** A host that answers the first wait with `first`, then hands back the link. */
function waitsThenLinks(first) {
  let n = 0;
  return {
    '/local/oauth/begin': () => ({ ok: true }),
    '/local/oauth/cancel': () => ({ ok: true }),
    '/local/oauth/wait': () => (++n === 1 ? first : { status: 'url', url: LINK }),
  };
}

test('a sign-in hands the whole redirect back, checked against the sign-in it started', async () => {
  const { web, calls } = setup({ host: waitsThenLinks({ status: 'waiting' }) });
  const result = await web.openAuthSessionAsync(AUTHORIZE, REDIRECT);
  assert.equal(result.type, 'success');
  assert.equal(result.url, LINK);
  // Registered with the host before the browser opened, under the sign-in's own state.
  assert.deepEqual(calls[0], { route: '/local/oauth/begin', url: AUTHORIZE, redirectUri: REDIRECT, state: STATE });
  assert.ok(calls.some((c) => c.route === '/local/oauth/wait' && c.state === STATE));
  // And nothing is left waiting on the host afterwards.
  assert.equal(calls.at(-1).route, '/local/oauth/cancel');
});

test('a link that is already there when the page starts waiting is handed straight back', async () => {
  const { web, calls } = setup({ host: waitsThenLinks({ status: 'url', url: LINK }) });
  const result = await web.openAuthSessionAsync(AUTHORIZE, REDIRECT);
  assert.equal(result.type, 'success');
  assert.equal(result.url, LINK);
  assert.equal(calls.filter((c) => c.route === '/local/oauth/wait').length, 1);
});

test('a sign-in that never comes back is given up on, not signed in', async () => {
  const { web } = setup({ host: waitsThenLinks({ status: 'gone' }) });
  assert.equal((await web.openAuthSessionAsync(AUTHORIZE, REDIRECT)).type, 'cancel');
});

test('giving up on a sign-in waiting in the browser ends it at once', async () => {
  const { web, calls, browserSignIn } = setup({
    host: {
      '/local/oauth/begin': () => ({ ok: true }),
      // Held open by the host until the sign-in is given up on, which it learns from the cancel call.
      '/local/oauth/wait': (_body, log) =>
        new Promise((resolve) => {
          const tick = setInterval(() => {
            if (log.some((c) => c.route === '/local/oauth/cancel')) {
              clearInterval(tick);
              resolve({ status: 'gone' });
            }
          }, 2);
        }),
      '/local/oauth/cancel': () => ({ ok: true }),
    },
  });
  const pending = web.openAuthSessionAsync(AUTHORIZE, REDIRECT);
  await new Promise((r) => setTimeout(r, 30));
  const started = Date.now();
  browserSignIn.cancelBrowserSignIn();
  const result = await pending;
  assert.equal(result.type, 'cancel');
  assert.ok(Date.now() - started < 500, 'the wait ends as soon as the person cancels, not when it runs out');
  assert.ok(calls.some((c) => c.route === '/local/oauth/cancel' && c.state === STATE));
});

test('the app says it is waiting on the browser, and stops saying so when the sign-in ends', async () => {
  const { web, browserSignIn } = setup({
    host: {
      '/local/oauth/begin': () => ({ ok: true }),
      '/local/oauth/wait': (_body, log) =>
        new Promise((resolve) => {
          const tick = setInterval(() => {
            if (log.some((c) => c.route === '/local/oauth/cancel')) {
              clearInterval(tick);
              resolve({ status: 'gone' });
            }
          }, 2);
        }),
      '/local/oauth/cancel': () => ({ ok: true }),
    },
  });
  const pending = web.openAuthSessionAsync(AUTHORIZE, REDIRECT);
  await new Promise((r) => setTimeout(r, 30));
  // This is what makes a screen offer to stop it, on a computer and not on a phone.
  assert.equal(browserSignIn.useBrowserSignIn(), true);
  await web.dismissBrowser();
  assert.equal((await pending).type, 'cancel');
  assert.equal(browserSignIn.useBrowserSignIn(), false);
});

test('a link that arrives while the cancel is on its way is still nobody’s sign-in', async () => {
  const { web, browserSignIn } = setup({
    host: {
      '/local/oauth/begin': () => ({ ok: true }),
      '/local/oauth/wait': () => new Promise((resolve) => setTimeout(() => resolve({ status: 'url', url: LINK }), 30)),
      '/local/oauth/cancel': () => ({ ok: true }),
    },
  });
  const pending = web.openAuthSessionAsync(AUTHORIZE, REDIRECT);
  await new Promise((r) => setTimeout(r, 10));
  browserSignIn.cancelBrowserSignIn();
  assert.equal((await pending).type, 'cancel');
});

test('giving up while the sign-in is still opening means the same thing', async () => {
  const { web, browserSignIn } = setup({
    host: {
      '/local/oauth/begin': () => {
        browserSignIn.cancelBrowserSignIn();
        throw new Error('the browser didn’t open');
      },
      '/local/oauth/cancel': () => ({ ok: true }),
    },
  });
  assert.equal((await web.openAuthSessionAsync(AUTHORIZE, REDIRECT)).type, 'cancel');
});

test('a host that refuses the sign-in says so, and other failures keep their error', async () => {
  const refused = setup({
    host: {
      '/local/oauth/begin': () => {
        throw new Error('This sign-in has nowhere to come back to.');
      },
      '/local/oauth/cancel': () => ({ ok: true }),
    },
  });
  await assert.rejects(() => refused.web.openAuthSessionAsync(AUTHORIZE, REDIRECT), /nowhere to come back to/);

  const notDesktop = setup({ desktop: null });
  await assert.rejects(() => notDesktop.web.openAuthSessionAsync(AUTHORIZE, REDIRECT), /needs the Clanker desktop app/);
});

test('a sign-in without a state is not trusted', async () => {
  const { web, calls } = setup({ host: { '/local/oauth/begin': () => ({ ok: true }) } });
  await assert.rejects(() => web.openAuthSessionAsync('https://example.com/authorize?client_id=abc', REDIRECT), /state/);
  assert.equal(calls.length, 0);
});

test('a sign-in that ends late can’t clear the one that took its place', () => {
  const { browserSignIn } = setup();
  let secondGaveUp = false;
  const stopFirst = browserSignIn.startBrowserSignIn(() => {});
  browserSignIn.startBrowserSignIn(() => {
    secondGaveUp = true;
  });
  stopFirst();
  browserSignIn.cancelBrowserSignIn();
  assert.equal(secondGaveUp, true);
});
