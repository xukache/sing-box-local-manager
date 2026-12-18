import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configuration } from '../../src/core/config.mjs';
import { SubscriptionStore } from '../../src/subscriptions/store.mjs';
import { Subscriptions } from '../../src/subscriptions/service.mjs';
import { makeServer } from '../../src/server.mjs';
import { subscriptionHarness, sampleSource } from '../fixtures/subscription-harness.mjs';

function baseline() {
  return {
    dns: { servers: [{ type: 'udp', tag: 'dns-0', server: '127.0.0.1' }], rules: [], final: 'dns-0' },
    inbounds: [{ type: 'mixed', tag: 'in', listen: '127.0.0.1', listen_port: 23456 }],
    experimental: { clash_api: { external_controller: '127.0.0.1:23457' }, cache_file: { enabled: false } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['node'], default: 'node' }, { type: 'trojan', tag: 'node', server: '192.0.2.1', server_port: 443, password: 'fixture-password' }],
    route: { final: 'select', default_domain_resolver: 'dns-0' },
  };
}
function source(node = 'node') {
  const base = baseline();
  return { ...base, outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: [node], default: node }, { type: 'trojan', tag: node, server: '192.0.2.1', server_port: 443, password: 'fixture-password' }] };
}
function updatedSource() {
  const value = sampleSource();
  value.outbounds.push({ type: 'trojan', tag: 'node C', server: '192.0.2.2', server_port: 443, password: 'fixture-password', tls: { enabled: true } });
  value.outbounds.find(item => item.tag === 'select').outbounds.push('node C');
  return value;
}

test('re-import replaces the snapshot and falls back when the saved node disappeared', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'subscription update '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(baseline()), {});
  let content = JSON.stringify(source());
  let header = 'upload=1;download=2;total=10';
  const logs = [];
  const service = new Subscriptions(store, configuration(baseline()), { execute: async () => ({}), download: async () => ({ content, userinfo: header }), log: (level, text) => logs.push(text) });
  const id = await service.import({ type: 'link', url: 'https://provider.invalid/sub', name: '主用' });
  const original = store.get(id);
  await store.transact(next => { const item = next.items.find(entry => entry.id === id); item.selection = 'node'; item.groupSelections = { select: 'node', missing: 'node' }; item.revision++; });
  content = JSON.stringify(source('node2'));
  header = 'upload=3;download=4;total=10';
  const result = await service.update(id);
  const item = store.get(id);
  assert.equal(result.nodeCount, 1);
  assert.equal(item.nodeCount, 1);
  assert.equal(item.selection, 'subscription-auto');
  assert.deepEqual(item.groupSelections, {});
  assert.equal(item.usage.remaining, 3);
  assert.notEqual(item.configRevision, original.configRevision);
  const snapshot = JSON.parse(await readFile(store.configPath(item), 'utf8'));
  assert(snapshot.outbounds.some(outbound => outbound.tag === 'node2'));
  assert.equal(logs.length, 0);

  await service.revert(id, result.previous, result.revision);
  const restored = store.get(id);
  assert.equal(restored.configRevision, original.configRevision);
  assert.equal(restored.nodeCount, original.nodeCount);
  assert.equal(restored.selection, 'node');
  await assert.rejects(service.revert(id, result.previous, result.revision), /未自动恢复/);
});

test('re-import aborts when the subscription changed during download', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'subscription race '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(baseline()), {});
  let mutate = async () => {};
  const service = new Subscriptions(store, configuration(baseline()), {
    execute: async () => ({}),
    download: async () => { await mutate(); return { content: JSON.stringify(source('node2')), userinfo: null }; },
  });
  const id = await service.import({ type: 'link', url: 'https://provider.invalid/sub' });
  mutate = () => store.transact(next => { const item = next.items.find(entry => entry.id === id); item.name = '改名'; item.revision++; });
  await assert.rejects(service.update(id), /订阅已改变/);
  assert.equal(store.get(id).name, '改名');
});

test('local files cannot be re-imported and the API rejects unknown ids', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'subscription local update '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(baseline()), {});
  const service = new Subscriptions(store, configuration(baseline()), { execute: async () => ({}) });
  await assert.rejects(service.update('local-original'), /本地配置/);
  const id = await service.import({ type: 'file', filename: 'local.json', content: JSON.stringify(source()) });
  await assert.rejects(service.update(id), /本地配置/);

  const { controller } = await subscriptionHarness(t);
  const { server, token } = makeServer(controller);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body) => fetch(origin + route, { method: 'POST', headers: { 'X-Manager-Token': token }, body: JSON.stringify(body) });
  assert.equal((await post('/api/subscriptions/update', { id: '00000000-0000-4000-8000-000000000000' })).status, 404);
});

test('updating the running subscription restarts it and restores the old snapshot on failure', async t => {
  let content = JSON.stringify(sampleSource());
  const { controller, calls } = await subscriptionHarness(t, { subscriptions: { download: async () => ({ content, userinfo: 'upload=1;download=2;total=10' }) } });
  const id = await controller.subscriptions.import({ type: 'link', url: 'https://provider.invalid/sub', name: '主用' });
  await controller.activate(id);
  await controller.start();
  assert.equal(calls.spawned, 1);
  const original = controller.store.get(id);
  content = JSON.stringify(updatedSource());
  let operation = controller.updateSubscription(id);
  await controller.operations.find(item => item.id === operation).promise;
  assert.equal(calls.spawned, 2);
  assert.equal(controller.phase, 'running');
  assert.equal(controller.store.get(id).nodeCount, 3);
  assert.equal((await controller.state()).nodes.length, 3);

  const start = controller.startInternal;
  let failures = 1;
  controller.startInternal = async function restart(...args) { if (failures-- > 0) throw new Error('restart denied'); return start.apply(this, args); };
  const beforeFailure = controller.store.get(id);
  content = JSON.stringify(sampleSource());
  operation = controller.updateSubscription(id);
  const job = controller.operations.find(item => item.id === operation);
  await job.promise;
  assert.equal(job.status, 'failed');
  assert.match(job.error, /已恢复原订阅/);
  const restored = controller.store.get(id);
  assert.equal(restored.configRevision, beforeFailure.configRevision);
  assert.equal(restored.nodeCount, 3);
  assert.equal(controller.phase, 'running');
});
