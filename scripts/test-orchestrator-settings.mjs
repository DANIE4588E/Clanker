// Orchestrator pairs in Settings: making, editing and deleting them, which one is in use, what
// happens when a pair loses a model, and how pairs go to a paired device. Running a conversation on
// a pair is the chat store's side of this and is tested there.
// Runs with: node --test --test-force-exit scripts/test-orchestrator-settings.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDevice, pair } from './devices.mjs';

const idOf = (d) => d.use('@/store/devices').selfDeviceId();

/** One device with the real settings store, and two providers to take models from. */
async function device(name) {
  const d = await makeDevice(name);
  const store = settings(d);
  store.upsertEndpoint({ id: 'ep-a', name: 'A', type: 'openai', baseUrl: 'http://a/v1', models: ['plan', 'work'] });
  store.upsertEndpoint({ id: 'ep-b', name: 'B', type: 'anthropic', baseUrl: 'http://b/v1', models: ['talk'] });
  return d;
}

const mod = (d) => d.use('@/store/settings');
const settings = (d) => mod(d).useSettings.getState();
const pairsOf = (d) => settings(d).orchestrators;
const pairById = (d, id) => pairsOf(d).find((p) => p.id === id);
/** What a device's own settings say about one pair: none, ready, incomplete or gone. */
const statusOf = (d, id) => mod(d).orchestratorStatus(settings(d), id).kind;

async function two(name) {
  const a = await device(`${name}-a`);
  const b = await device(`${name}-b`);
  await pair(a, b);
  return [a, b];
}
const sync = (from, to) => from.use('@/lib/devices/sync').syncWith(idOf(to));
const syncBoth = async (a, b) => {
  await sync(a, b);
  await sync(b, a);
};

const example = { name: 'Serious', planner: { endpointId: 'ep-a', model: 'plan', effort: 'high' }, executor: { endpointId: 'ep-b', model: 'talk' } };

test('a pair is made with a tidied name, changed, and deleted', async () => {
  const d = await device('orc-make');
  const id = settings(d).addOrchestrator({ ...example, name: '  Serious work  ', executor: { ...example.executor, effort: '' } });
  const made = pairById(d, id);
  assert.equal(made.name, 'Serious work', 'surrounding spaces go');
  assert.equal(made.planner.effort, 'high', 'the planner keeps its own level');
  assert.equal(made.executor.effort, undefined, 'an empty level is no level, not a saved one');
  assert.ok(id && !id.includes(':'), 'the id works as a sync key');

  // A second pair gets its own id and stays separate from the first.
  const other = settings(d).addOrchestrator(example);
  assert.notEqual(other, id);
  assert.equal(pairsOf(d).length, 2);

  settings(d).updateOrchestrator(id, { name: 'x'.repeat(100), planner: { endpointId: 'ep-b', model: 'talk' } });
  const edited = pairById(d, id);
  assert.equal(edited.name.length, mod(d).ORCHESTRATOR_NAME_MAX, 'a name is cut to what the model list shows');
  assert.equal(edited.planner.endpointId, 'ep-b');
  assert.equal(edited.executor.model, 'talk', 'the other side is left alone');

  settings(d).updateOrchestrator('missing', { name: 'nope' });
  assert.equal(pairsOf(d).length, 2, 'an edit to a pair that isn’t there doesn’t make one');

  settings(d).removeOrchestrator(id);
  assert.deepEqual(pairsOf(d).map((p) => p.id), [other]);
});

test('the pair in use picks its planner, and choosing a model leaves pair mode', async () => {
  const d = await device('orc-active');
  const id = settings(d).addOrchestrator(example);

  settings(d).setActiveOrchestrator(id);
  assert.deepEqual(settings(d).active, { endpointId: 'ep-a', model: 'plan' }, 'the picked model is the pair’s planner');
  assert.equal(settings(d).activeOrchestratorId, id);

  // A model of the user's own isn't a pair's model any more.
  settings(d).setActive({ endpointId: 'ep-b', model: 'talk' });
  assert.equal(settings(d).activeOrchestratorId, undefined);
  assert.deepEqual(settings(d).active, { endpointId: 'ep-b', model: 'talk' });

  settings(d).setActiveOrchestrator(id);
  settings(d).setActiveOrchestrator(undefined);
  assert.equal(settings(d).activeOrchestratorId, undefined, 'no pair');
  assert.deepEqual(settings(d).active, { endpointId: 'ep-a', model: 'plan' }, 'and the model stays where it was');

  // A pair that isn't here doesn't quietly become another one.
  settings(d).setActiveOrchestrator('gone-id');
  assert.equal(settings(d).activeOrchestratorId, 'gone-id');
  assert.deepEqual(settings(d).active, { endpointId: 'ep-a', model: 'plan' });
  assert.equal(mod(d).activeOrchestrator(settings(d)), null);
});

test('editing the pair in use moves the picked model with it, on one provider too', async () => {
  const d = await device('orc-follow');
  const id = settings(d).addOrchestrator(example);
  settings(d).setActiveOrchestrator(id);

  settings(d).updateOrchestrator(id, { planner: { endpointId: 'ep-a', model: 'work', effort: 'low' } });
  assert.deepEqual(settings(d).active, { endpointId: 'ep-a', model: 'work' }, 'another model on the same provider counts');

  // A pair changed on another device — the write the sync uses — moves it the same way.
  settings(d).putOrchestrator({ id, name: 'Serious', planner: { endpointId: 'ep-b', model: 'talk' }, executor: { endpointId: 'ep-a', model: 'plan' } });
  assert.deepEqual(settings(d).active, { endpointId: 'ep-b', model: 'talk' });
  assert.equal(pairById(d, id).executor.model, 'plan', 'the pair itself came through whole');

  // A pair that isn't the one in use never touches the picked model.
  const idle = settings(d).addOrchestrator({ name: 'Idle', planner: { endpointId: 'ep-b', model: 'talk' }, executor: { endpointId: 'ep-b', model: 'talk' } });
  settings(d).updateOrchestrator(idle, { planner: { endpointId: 'ep-a', model: 'plan' } });
  assert.deepEqual(settings(d).active, { endpointId: 'ep-b', model: 'talk' });
  assert.equal(pairById(d, idle).planner.model, 'plan');
});

test('deleting the pair in use leaves the chat on the model it was on', async () => {
  const d = await device('orc-remove');
  const id = settings(d).addOrchestrator(example);
  settings(d).setActiveOrchestrator(id);
  settings(d).removeOrchestrator(id);
  assert.deepEqual(settings(d).active, { endpointId: 'ep-a', model: 'plan' }, 'no other model is chosen for it');
  assert.equal(settings(d).activeOrchestratorId, undefined);
  assert.deepEqual(mod(d).orchestratorStatus(settings(d), id), { kind: 'gone', id });
});

test('a pair that lost its provider stays, and says which side needs a model', async () => {
  const d = await device('orc-broken');
  const id = settings(d).addOrchestrator(example);
  settings(d).setActiveOrchestrator(id);

  settings(d).removeEndpoint('ep-a');
  const kept = pairById(d, id);
  assert.ok(kept, 'the pair the user made isn’t deleted with its provider');
  assert.deepEqual(kept.planner, { endpointId: 'ep-a', model: 'plan', effort: 'high' }, 'and it still says what it lost');
  assert.deepEqual(mod(d).missingOrchestratorSides(settings(d).endpoints, kept), ['planner']);
  assert.equal(mod(d).resolveOrchestrator(settings(d), id), null, 'nothing runs on half a pair');
  assert.deepEqual(mod(d).orchestratorStatus(settings(d), id), { kind: 'incomplete', pair: kept, missing: ['planner'] });
  assert.equal(settings(d).activeOrchestratorId, id, 'it stays the pair in use, so a screen can ask for a model');
  // The plain model only moved because the model itself is gone, which is removeEndpoint's own doing.
  assert.deepEqual(settings(d).active, { endpointId: 'ep-b', model: 'talk' });

  // Giving it a model makes it usable again, and it's still the same pair.
  settings(d).upsertEndpoint({ id: 'ep-c', name: 'C', type: 'openai', baseUrl: 'http://c/v1', models: ['think'] });
  settings(d).updateOrchestrator(id, { planner: { endpointId: 'ep-c', model: 'think' } });
  const fixed = mod(d).resolveOrchestrator(settings(d), id);
  assert.equal(fixed.pair.id, id);
  assert.equal(fixed.planner.endpoint.id, 'ep-c');
  assert.equal(fixed.executor.endpoint.id, 'ep-b');
  assert.deepEqual(settings(d).active, { endpointId: 'ep-c', model: 'think' }, 'the picked model followed the repair');
});

test('a pair from outside the app is only taken as it could be', async () => {
  const d = await device('orc-scrub');
  const { sanitizeOrchestrator, ORCHESTRATOR_NAME_MAX } = mod(d);
  const both = (pair) => ({ planner: { endpointId: 'ep-a', model: 'plan' }, executor: { endpointId: 'ep-b', model: 'talk' }, ...pair });

  assert.equal(sanitizeOrchestrator(undefined), null);
  assert.equal(sanitizeOrchestrator('pair'), null);
  assert.equal(sanitizeOrchestrator({ id: 'p1', planner: { endpointId: 'ep-a', model: 'plan' } }), null, 'both sides or nothing');
  assert.equal(sanitizeOrchestrator({ id: 'p1', executor: { endpointId: 'ep-a', model: 'plan' } }), null);
  assert.equal(sanitizeOrchestrator(both({ id: '' })), null);
  assert.equal(sanitizeOrchestrator(both({ id: 'a:b' })), null, 'an id is one sync key');
  assert.equal(sanitizeOrchestrator(both({ planner: { model: 'plan' } })), null, 'a side needs its provider');
  assert.equal(sanitizeOrchestrator(both({ planner: { endpointId: 'ep-a', model: 7 } })), null);

  const scrubbed = sanitizeOrchestrator(
    both({ id: 'p1', name: `  ${'y'.repeat(60)}  `, planner: { endpointId: 'ep-a', model: 'plan', effort: 'high', extra: 1 }, executor: { endpointId: 'ep-b', model: 'talk', effort: null }, own: 'x' })
  );
  assert.deepEqual(scrubbed, {
    id: 'p1',
    name: 'y'.repeat(ORCHESTRATOR_NAME_MAX),
    planner: { endpointId: 'ep-a', model: 'plan', effort: 'high' },
    executor: { endpointId: 'ep-b', model: 'talk' },
  });

  // Junk written as if a device sent it leaves the list alone.
  const source = d.use('@/lib/devices/sources').SOURCES.o;
  const before = pairsOf(d);
  source.write('p1', { id: 'p1', name: 7, planner: {}, executor: [] });
  source.write('p1', undefined);
  source.write('other-key', both({ id: 'p1', name: 'A' }));
  assert.deepEqual(pairsOf(d), before, 'nothing lands from a bad item');
  source.write('p1', both({ id: 'p1', name: 'A' }));
  assert.equal(pairById(d, 'p1').name, 'A');
  source.remove('p1');
  assert.equal(pairById(d, 'p1'), undefined);
});

test('each side of a pair keeps its own thinking level', async () => {
  const d = await device('orc-effort');
  const { resolveOrchestratorEffort, resolveOrchestrator } = mod(d);
  settings(d).upsertEndpoint({
    id: 'ep-a',
    name: 'A',
    type: 'openai',
    baseUrl: 'http://a/v1',
    models: ['plan', 'work', 'fast'],
    efforts: { plan: ['minimal', 'low', 'high'], work: ['low', 'medium'] },
    modelOptions: { fast: { reasoningDisabled: true } },
  });
  const id = settings(d).addOrchestrator({ name: 'Levels', planner: { endpointId: 'ep-a', model: 'plan', effort: 'high' }, executor: { endpointId: 'ep-a', model: 'work' } });

  const pair = pairById(d, id);
  assert.deepEqual(resolveOrchestratorEffort(settings(d).endpoints, pair.planner), { levels: ['minimal', 'low', 'high'], level: 'high' });
  assert.deepEqual(resolveOrchestratorEffort(settings(d).endpoints, pair.executor), { levels: ['low', 'medium'], level: 'medium' }, 'no level saved is the provider default');

  settings(d).updateOrchestrator(id, { executor: { endpointId: 'ep-a', model: 'work', effort: 'low' } });
  const both = resolveOrchestrator(settings(d), id);
  assert.equal(both.planner.effort, 'high', 'the planner didn’t move when the executor did');
  assert.equal(both.executor.effort, 'low');

  // A level the new model doesn't take falls back to that model's default, not to a chat's slider.
  settings(d).updateOrchestrator(id, { planner: { endpointId: 'ep-a', model: 'work', effort: 'minimal' } });
  assert.equal(resolveOrchestrator(settings(d), id).planner.effort, 'medium');

  // A model with no thinking at all has no level to speak of, saved or not.
  assert.equal(resolveOrchestratorEffort(settings(d).endpoints, { endpointId: 'ep-a', model: 'fast', effort: 'high' }), null);
});

test('pairs go to the paired device, and each device keeps its own pick', async () => {
  const [a, b] = await two('orc-sync');
  const id = settings(a).addOrchestrator(example);
  settings(a).setActiveOrchestrator(id);
  settings(b).setActive({ endpointId: 'ep-b', model: 'talk' });
  await syncBoth(a, b);

  assert.deepEqual(pairById(b, id), pairById(a, id), 'the pair itself travels');
  assert.equal(settings(b).activeOrchestratorId, undefined, 'which pair a device is on doesn’t');
  assert.deepEqual(settings(b).active, { endpointId: 'ep-b', model: 'talk' }, 'nor does the model it picked');

  settings(b).updateOrchestrator(id, { name: 'Renamed on B' });
  await syncBoth(a, b);
  assert.equal(pairById(a, id).name, 'Renamed on B', 'and an edit travels back');

  // Two devices that made pairs of their own keep both.
  const onA = settings(a).addOrchestrator({ name: 'A only', planner: { endpointId: 'ep-a', model: 'plan' }, executor: { endpointId: 'ep-a', model: 'work' } });
  const onB = settings(b).addOrchestrator({ name: 'B only', planner: { endpointId: 'ep-b', model: 'talk' }, executor: { endpointId: 'ep-b', model: 'talk' } });
  await syncBoth(a, b);
  assert.deepEqual([!!pairById(a, onB), !!pairById(b, onA)], [true, true]);

  settings(b).removeOrchestrator(onB);
  await syncBoth(a, b);
  assert.equal(pairById(a, onB), undefined, 'and deleting one deletes it everywhere');

  // A pair whose provider went stays on the list, broken rather than quietly dropped.
  settings(a).removeEndpoint('ep-b');
  await syncBoth(a, b);
  const kept = pairById(b, id);
  assert.ok(kept, 'the pair stays');
  assert.equal(kept.executor.endpointId, 'ep-b', 'still naming the provider that went');
  assert.equal(statusOf(b, id), 'incomplete');
  assert.deepEqual(mod(b).missingOrchestratorSides(settings(b).endpoints, kept), ['executor']);
});

test('a pair follows its provider when two endpoints become one, and so does the chat on it', async () => {
  const [a, b] = await two('orc-merge');
  const lan = 'http://192.168.1.148:8080/v1';
  const pub = 'http://219.74.221.114:8080/v1';
  // One server known by two addresses: 'a0' on B at its public one, 'ep-a' on A at its LAN one.
  settings(a).upsertEndpoint({ id: 'ep-a', name: 'A', type: 'openai', baseUrl: lan, altBaseUrls: [pub], models: ['plan', 'work'] });
  settings(b).upsertEndpoint({ id: 'a0', name: 'A0', type: 'openai', baseUrl: pub, models: ['plan', 'work'] });
  // The pair and the chat both sit on 'ep-a', the endpoint that sorts second and so goes.
  const id = settings(b).addOrchestrator({ name: 'On the server', planner: { endpointId: 'ep-a', model: 'plan' }, executor: { endpointId: 'ep-a', model: 'work' } });
  const chat = b.use('@/store/chats').useChats.getState().create('ep-a', 'plan', { orchestratorId: id });
  // A chat goes over with something in it.
  b.use('@/store/chats').useChats.getState().addMessage(chat, { role: 'user', content: [{ type: 'text', text: 'hi' }], status: 'done' });
  settings(b).setActiveOrchestrator(id);

  for (let i = 0; i < 2; i++) await syncBoth(a, b);

  for (const d of [a, b]) {
    const ids = settings(d).endpoints.map((e) => e.id);
    assert.ok(!ids.includes('ep-a'), 'the endpoint that went took nothing of the pair with it');
    assert.ok(ids.includes('a0'), 'the one that stayed');
    const pair = pairById(d, id);
    assert.deepEqual([pair.planner.endpointId, pair.executor.endpointId], ['a0', 'a0'], 'both sides were repointed');
    assert.equal(statusOf(d, id), 'ready', 'so the pair runs again by itself');
    const row = d.use('@/store/chats').useChats.getState().conversations[chat];
    assert.equal(row.endpointId, 'a0', 'the chat moved to the endpoint that stayed');
    assert.equal(row.orchestratorId, id, 'and still uses the pair it picked');
  }
  assert.deepEqual(settings(b).active, { endpointId: 'a0', model: 'plan' }, 'the model in use followed too');
});

test('models, providers and pairs go where they are put, and a provider\'s model order syncs', async () => {
  const [a, b] = await two('orc-move');
  const s = settings(a);
  s.upsertEndpoint({ id: 'ep-a', name: 'A', type: 'openai', baseUrl: 'http://a/v1', models: ['one', 'two', 'three'] });
  await syncBoth(a, b);
  const models = (d) => settings(d).endpoints.find((e) => e.id === 'ep-a').models;

  s.moveModel('ep-a', 'one', 'three');
  assert.deepEqual(models(a), ['two', 'three', 'one'], 'down, to the end');
  s.moveModel('ep-a', 'one', 'three');
  assert.deepEqual(models(a), ['two', 'one', 'three'], 'and back up one');
  const before = settings(a).endpoints;
  s.moveModel('ep-a', 'one', 'gone');
  s.moveModel('gone', 'one', 'two');
  s.moveEndpoint('ep-a', 'gone');
  assert.equal(settings(a).endpoints, before, 'a move to or from something missing changes nothing');
  await syncBoth(a, b);
  assert.deepEqual(models(b), ['two', 'one', 'three']);

  s.moveEndpoint('ep-b', 'ep-a');
  assert.deepEqual(settings(a).endpoints.map((e) => e.id), ['ep-b', 'ep-a']);
  const [x, y] = [s.addOrchestrator(example), s.addOrchestrator(example)];
  s.moveOrchestrator(y, x);
  assert.deepEqual(pairsOf(a).map((p) => p.id), [y, x]);
});

test('favorite models keep their order, go with what they name, and sync', async () => {
  const [a, b] = await two('fav');
  const id = settings(a).addOrchestrator(example);
  const keys = ['ep-a/plan', 'ep-b/talk', `orchestrator/${id}`];
  for (const key of [...keys, keys[0]]) settings(a).setFavoriteModel(key, true);
  assert.deepEqual([...settings(a).favoriteModels], keys, 'each once, in the order added');
  settings(a).moveFavoriteModel(keys[2], keys[0]);
  await syncBoth(a, b);
  assert.deepEqual([...settings(b).favoriteModels], [keys[2], keys[0], keys[1]]);
  settings(b).setFavoriteModel(keys[0], false);
  await syncBoth(b, a);
  assert.deepEqual([...settings(a).favoriteModels], [keys[2], keys[1]]);
  settings(a).removeOrchestrator(id);
  settings(a).removeEndpoint('ep-b');
  assert.equal(settings(a).favoriteModels.length, 0);
});

test('favorites are listed on top, except in a search', async () => {
  const d = await makeDevice('fav-list');
  const { withFavorites } = d.use('@/lib/favoriteModels');
  const row = (source, model) => ({ key: `${source}-${model}`, favoriteKey: `${source}/${model}`, model, display: model, selected: false, onPress() {} });
  const lists = [
    { key: 'x', title: 'X', data: [row('x', 'one'), row('x', 'two')] },
    { key: 'y', title: 'Y', data: [row('y', 'one')] },
  ];
  const moves = [];
  const show = (keys, searching = false, sections = lists) => withFavorites(sections, keys, searching, (...m) => moves.push(m));
  const [top, x] = show(['y/one', 'gone/model', 'x/one']);
  assert.equal(top.title, 'Favorites');
  assert.equal(top.data.map((r) => `${r.display} ${r.from}`).join(), 'one Y,one X', 'same names say whose they are; a missing model is left out');
  assert.equal(x.data.map((r) => r.favorite).join(), 'true,false', 'a favorite stays in its own list, marked');
  top.data[0].moveTo(top.data[1]);
  assert.equal(moves.join(), 'y/one,x/one');
  assert.equal(show(['x/one'], true)[0].key, 'x');
  assert.equal(show([])[0].key, 'x');
  assert.equal(show(['x/one'], false, [{ key: 'side-follow', title: 'Side chat', data: [] }, ...lists])[1].key, 'favorites');
});
