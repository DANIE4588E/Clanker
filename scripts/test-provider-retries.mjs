import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');

function harness(extra = {}) {
  let now = 1_800_000_000_000;
  let next = 0;
  const timers = new Map();
  const waits = [];
  class Clock extends Date { static now() { return now; } }
  const cache = new Map();
  const state = {
    byAccount: {}, setLastUsedAccount() {},
    refreshAccount: async () => null,
  };
  const deps = {
    '@/lib/net': { fetch: async () => { throw new Error('unexpected network request'); } },
    '@/store/subscriptionUsage': { useSubscriptionUsage: { getState: () => state } },
    ...extra,
  };
  function load(file) {
    const abs = path.resolve(root, 'src', file.endsWith('.ts') ? file : `${file}.ts`);
    if (cache.has(abs)) return cache.get(abs);
    const code = ts.transpileModule(readFileSync(abs, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const mod = { exports: {} };
    cache.set(abs, mod.exports);
    const evaluate = vm.runInNewContext(`(function(require,module,exports){${code}\n})`, {
      Date: Clock, Error, Promise, Map, Set, Number, JSON, console,
      setTimeout: (fn, delay) => { const id = ++next; timers.set(id, { fn, at: now + delay }); waits.push(delay); return id; },
      clearTimeout: (id) => timers.delete(id),
    }, { filename: abs });
    evaluate((spec) => {
      if (spec in deps) return deps[spec];
      if (spec === '../subscriptions') return load('lib/subscriptions/router');
      if (spec.startsWith('.')) return load(path.relative(path.join(root, 'src'), path.resolve(path.dirname(abs), spec)));
      throw new Error(`Missing mock: ${spec}`);
    }, mod, mod.exports);
    return mod.exports;
  }
  async function flush() { for (let i = 0; i < 80; i++) await Promise.resolve(); }
  async function advance(ms) {
    await flush();
    const end = now + ms;
    for (;;) {
      const entry = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      now = entry[1].at;
      timers.delete(entry[0]);
      entry[1].fn();
      await flush();
    }
    now = end;
    await flush();
  }
  return { load, state, timers, waits, advance, flush, now: () => now };
}
const endpoint = { id: 'ep', name: 'Codex', type: 'codex', baseUrl: 'https://example.test', models: ['test'],
  accountMode: 'auto', subscriptionAccounts: [{ id: 'a', label: 'A', addedAt: 1 }, { id: 'b', label: 'B', addedAt: 2 }] };
const opts = () => ({ signal: new AbortController().signal, model: 'test' });

test('API backoff is exactly 5s, 10s, 20s, then returns the last error', async () => {
  const h = harness();
  const { ProviderError } = h.load('lib/providers/http');
  const { withProviderRetries } = h.load('lib/providers/retry');
  const times = [];
  const error = new ProviderError('unavailable', 503);
  const result = withProviderRetries(async () => { times.push(h.now()); throw error; });
  const rejected = assert.rejects(result, (e) => e === error);
  const start = h.now();
  await h.advance(4999); assert.equal(times.length, 1);
  await h.advance(1); assert.equal(times.length, 2);
  await h.advance(9999); assert.equal(times.length, 2);
  await h.advance(1); assert.equal(times.length, 3);
  await h.advance(20000); await rejected;
  assert.deepEqual(times.map((t) => t - start), [0, 5000, 15000, 35000]);
  assert.deepEqual(h.waits, [5000, 10000, 20000]);
  assert.equal(h.timers.size, 0);
});

test('retry succeeds without restarting the backoff budget', async () => {
  const h = harness(); const { withProviderRetries } = h.load('lib/providers/retry');
  let calls = 0;
  const result = withProviderRetries(async () => { if (++calls < 3) throw new TypeError('Failed to fetch'); return 'ok'; });
  await h.advance(15000); assert.equal(await result, 'ok'); assert.equal(calls, 3);
});

test('permanent, programming and abort errors never retry', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http');
  const { withProviderRetries } = h.load('lib/providers/retry');
  for (const error of [400, 401, 403, 404, 410, 422].map((s) => new ProviderError('bad request', s))
    .concat([new Error('bug'), Object.assign(new Error('network error'), { name: 'AbortError' })])) {
    await assert.rejects(withProviderRetries(async () => { throw error; }), (e) => e === error);
  }
  assert.deepEqual(h.waits, []);
});

test('Stop cancels API backoff immediately and cannot issue a later request', async () => {
  const h = harness(); const controller = new AbortController(); let calls = 0;
  const result = h.load('lib/providers/retry').withProviderRetries(async () => { calls++; throw new Error('fetch failed'); }, { signal: controller.signal });
  await h.flush(); controller.abort();
  await assert.rejects(result, /Aborted/); assert.equal(h.timers.size, 0);
  await h.advance(60000); assert.equal(calls, 1);
});

test('quota hints preserve multi-day resets, structured bodies, and exhausted response windows', () => {
  const h = harness(); const { providerRetryAfterMs, parseRetryAfterMs } = h.load('lib/providers/retryAfter');
  assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '604800' })), 604800000);
  assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': new Date(h.now() + 86400000).toUTCString() })), 86400000);
  for (const raw of ['0', '-1', 'NaN', '']) assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': raw })), undefined);
  assert.equal(providerRetryAfterMs(undefined, { error: { type: 'usage_limit_reached', resets_at: (h.now() + 7200000) / 1000 } }), 7200000);
  assert.equal(providerRetryAfterMs(undefined, { error: { details: [{ retryDelay: '17.5s' }] } }), 17500);
  assert.equal(providerRetryAfterMs(undefined, 'Your quota will reset after 2h7m23s'), 7643000);
  assert.equal(providerRetryAfterMs(new Headers({ 'retry-after': '30', 'x-codex-primary-used-percent': '100', 'x-codex-primary-reset-after-seconds': '7200' })), 7200000);
  assert.equal(providerRetryAfterMs(new Headers({ 'anthropic-ratelimit-unified-7d-utilization': '1', 'anthropic-ratelimit-unified-7d-reset': String((h.now() + 86400000) / 1000) })), 86400000);
});

test('HTTP and SSE quota errors retain typed status and retry timing', async () => {
  const body = { error: { type: 'usage_limit_reached', resets_at: 1_800_007_200 } };
  const h = harness({ '@/lib/net': { fetch: async () => new Response(JSON.stringify(body), { status: 429 }) } });
  const http = h.load('lib/providers/http');
  await assert.rejects(http.request('https://example.test', {}), (e) => e instanceof http.ProviderError && e.retryAfterMs === 7200000);
  const streamed = http.streamError(body.error);
  assert.equal(streamed.status, 429); assert.equal(streamed.retryAfterMs, 7200000);
  assert.equal(http.streamError({ type: 'overloaded_error', message: 'busy' }).status, 529);
});

test('manual subscription resumes only the selected account after its full quota reset', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http'); const { withSubscriptionAccount } = h.load('lib/providers/subscriptionRoute');
  const times = []; const start = h.now();
  const result = withSubscriptionAccount({ ...endpoint, accountMode: 'manual', activeAccountId: 'a' }, opts(), async (account) => {
    times.push([account.id, h.now() - start]);
    if (times.length === 1) throw new ProviderError('quota', 429, 7200000);
    return 'resumed';
  });
  await h.advance(7199999); assert.equal(times.length, 1);
  await h.advance(1); assert.equal(await result, 'resumed');
  assert.deepEqual(times, [['a', 0], ['a', 7200000]]);
});

test('auto subscription uses another account immediately before waiting', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http'); const tried = [];
  const result = await h.load('lib/providers/subscriptionRoute').withSubscriptionAccount(endpoint, opts(), async (a) => {
    tried.push(a.id); if (a.id === 'a') throw new ProviderError('quota', 429, 3600000); return a.id;
  });
  assert.equal(result, 'b'); assert.deepEqual(tried, ['a', 'b']); assert.deepEqual(h.waits, []);
});

test('all subscriptions exhausted: resume at the earliest account reset', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http'); const tried = []; const start = h.now();
  const result = h.load('lib/providers/subscriptionRoute').withSubscriptionAccount(endpoint, opts(), async (a) => {
    tried.push([a.id, h.now() - start]);
    if (tried.length <= 2) throw new ProviderError('quota', 429, a.id === 'a' ? 20000 : 10000);
    return a.id;
  });
  await h.advance(10000); assert.equal(await result, 'b');
  assert.deepEqual(tried, [['a', 0], ['b', 0], ['b', 10000]]);
});

test('fresh quota lookup fills missing error hints and respects the longest exhausted window', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http'); let refreshes = 0; let calls = 0;
  h.state.refreshAccount = async () => { refreshes++; return { windows: [
    { remainingPercent: 0, resetsAt: h.now() + 10000 }, { remainingPercent: 0, resetsAt: h.now() + 20000 },
  ] }; };
  const result = h.load('lib/providers/subscriptionRoute').withSubscriptionAccount({ ...endpoint, accountMode: 'manual' }, opts(), async () => {
    if (++calls === 1) throw new ProviderError('quota', 429); return 'ok';
  });
  await h.advance(19999); assert.equal(calls, 1); assert.equal(refreshes, 1);
  await h.advance(1); assert.equal(await result, 'ok');
});

test('known exhausted quotas wait before sending, ignoring unrelated model windows', async () => {
  const h = harness(); const start = h.now(); const tried = [];
  h.state.byAccount['ep:a'] = { windows: [{ id: 'five_hour', remainingPercent: 0, resetsAt: start + 5000 }, { id: 'seven_day_sonnet', remainingPercent: 0, resetsAt: start + 50000 }] };
  const result = h.load('lib/providers/subscriptionRoute').withSubscriptionAccount({ ...endpoint, accountMode: 'manual' }, { ...opts(), model: 'claude-opus-4-6' }, async () => { tried.push(h.now() - start); return 'ok'; });
  await h.advance(4999); assert.deepEqual(tried, []);
  await h.advance(1); assert.equal(await result, 'ok'); assert.deepEqual(tried, [5000]);
});

test('unknown quota reset uses five-minute cooldown, not rapid API retries', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http'); let calls = 0;
  const result = h.load('lib/providers/subscriptionRoute').withSubscriptionAccount({ ...endpoint, accountMode: 'manual' }, opts(), async () => {
    if (++calls === 1) throw new ProviderError('quota', 429); return 'ok';
  });
  await h.advance(299999); assert.equal(calls, 1);
  await h.advance(1); assert.equal(await result, 'ok');
});

test('Stop cancels quota waits, even weekly resets beyond native timer range', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http'); const controller = new AbortController(); let calls = 0;
  const result = h.load('lib/providers/subscriptionRoute').withSubscriptionAccount({ ...endpoint, accountMode: 'manual' }, { signal: controller.signal }, async () => {
    calls++; throw new ProviderError('quota', 429, 3_000_000_000);
  });
  await h.flush(); assert.equal(h.timers.size, 1); assert.ok(Math.max(...h.waits) <= 60000);
  controller.abort(); await assert.rejects(result, /Aborted/); assert.equal(h.timers.size, 0);
  await h.advance(86400000); assert.equal(calls, 1);
});

test('401 never waits: auto fails over and manual stays selected', async () => {
  for (const mode of ['auto', 'manual']) {
    const h = harness(); const { ProviderError } = h.load('lib/providers/http'); const tried = [];
    const result = h.load('lib/providers/subscriptionRoute').withSubscriptionAccount({ ...endpoint, accountMode: mode }, opts(), async (a) => {
      tried.push(a.id); if (a.id === 'a') throw new ProviderError('expired', 401); return 'ok';
    });
    if (mode === 'manual') { await assert.rejects(result, /expired/); assert.deepEqual(tried, ['a']); }
    else { assert.equal(await result, 'ok'); assert.deepEqual(tried, ['a', 'b']); }
    assert.deepEqual(h.waits, []);
  }
});

function wrappedAdapter(adapter) {
  const deps = { '../secrets': { withSavedHeaders: async (e) => e }, './reach': { baseUrls: () => ['one'] }, './local': { local: adapter } };
  for (const [file, key] of [['openai', 'openai'], ['anthropic', 'anthropic'], ['ollama', 'ollama'], ['gemini', 'gemini'], ['codex', 'codex'], ['claudeSub', 'claudeSub'], ['antigravity', 'antigravity']]) deps[`./${file}`] = { [key]: adapter };
  return harness(deps);
}

test('provider wrapper retries only the latest step, never completed tool calls', async () => {
  let toolRuns = 0; let calls = 0; const prompts = [];
  const h = wrappedAdapter({ stream: async (o) => {
    calls++; prompts.push(JSON.stringify(o.messages));
    if (calls === 1) return { toolCalls: [{ id: 'c1', name: 'write_file', input: {} }] };
    if (calls === 2 || calls === 3) throw new Error('fetch failed');
    o.onToken('finished'); return { toolCalls: [] };
  } });
  const adapter = h.load('lib/providers/index').getAdapter('openai');
  const request = { endpoint: { ...endpoint, type: 'openai' }, model: 'test', signal: new AbortController().signal, messages: [{ role: 'user', text: 'do it', images: [] }], onToken() {} };
  const first = await adapter.stream(request);
  for (const _call of first.toolCalls) toolRuns++;
  const messages = [...request.messages, { role: 'tool', text: '', images: [], results: [{ callId: 'c1', name: 'write_file', output: 'done' }] }];
  const final = adapter.stream({ ...request, messages });
  await h.advance(15000); await final;
  assert.equal(toolRuns, 1); assert.equal(calls, 4);
  assert.equal(prompts[1], prompts[2]); assert.equal(prompts[2], prompts[3]);
  assert.notEqual(prompts[0], prompts[1]);
});

test('no replay after partial text, reasoning, or tools (even without optional consumers)', async () => {
  for (const callback of ['onToken', 'onReasoning', 'onToolDraft']) {
    let calls = 0;
    const h = wrappedAdapter({ stream: async (o) => { calls++; o[callback](callback === 'onToolDraft' ? { index: 0, id: 'a', name: 'write_file', args: '' } : 'partial'); throw new Error('fetch failed'); } });
    await assert.rejects(h.load('lib/providers/index').getAdapter('openai').stream({ endpoint: { ...endpoint, type: 'openai' }, model: 'test', messages: [], signal: new AbortController().signal, onToken() {} }), /fetch failed/);
    assert.equal(calls, 1); assert.deepEqual(h.waits, []);
  }
});

test('subscription 429 never falls through to short API backoff', async () => {
  const h = harness(); const { ProviderError } = h.load('lib/providers/http');
  await assert.rejects(h.load('lib/providers/retry').withProviderRetries(async () => { throw new ProviderError('quota', 429); }, { subscription: true }), /quota/);
  assert.deepEqual(h.waits, []);
});
