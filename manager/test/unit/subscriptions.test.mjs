import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { SubscriptionStore } from '../../src/subscriptions/store.mjs';
import { Subscriptions } from '../../src/subscriptions/service.mjs';
import { configuration } from '../../src/core/config.mjs';

function source() {
  return { inbounds: [{ type: 'mixed', listen: '127.0.0.1', listen_port: 23456 }], experimental: { clash_api: { external_controller: '127.0.0.1:23457' } }, outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['node'], default: 'node' }, { type: 'trojan', tag: 'node', server: '192.0.2.1', server_port: 443, password: 'fixture-password', tls: { enabled: true } }], route: { final: 'select' } };
}
test('native Clash mapping and real kernel check accept all five protocols in composed config', async t => {
  const { rootDirectory } = await import('../../src/core/config.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'subscription import '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(source()), {});
  const service = new Subscriptions(store, configuration(source()));
  service.root = rootDirectory;
  const protocols = JSON.parse(await readFile(new URL('../fixtures/subscriptions/protocols.json', import.meta.url), 'utf8')).slice(0, 5);
  const id = await service.import({ type: 'file', filename: 'fixtures.yaml', content: stringify({ proxies: protocols }) });
  assert.equal(store.get(id).nodeCount, 5);
  assert.equal(store.data.selectedSubscriptionId, 'local-original');
});
test('import, scoped refresh, rename and undo persist without changing selected source', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'subscription service '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(source()), {});
  let fail = false; let resolveDownload; const downloadOptions = [];
  const service = new Subscriptions(store, configuration(source()), { execute: async () => ({}), download: async (_url, options) => {
    downloadOptions.push(options);
    if (resolveDownload) await new Promise(resolve => { resolveDownload = resolve; });
    if (fail) throw new Error('https://provider.invalid/?token=fixture-secret');
    return { content: JSON.stringify(source()), userinfo: 'upload=1;download=2;total=10' };
  } });
  const id = await service.import({ type: 'link', url: 'https://provider.invalid/?token=fixture-secret', name: '备用' });
  assert.equal(store.get(id).usage.remaining, 7);
  assert(!JSON.stringify(service.list()).includes('fixture-secret'));
  await assert.rejects(service.import({ type: 'link', url: 'https://provider.invalid/?token=fixture-secret' }), /已导入/);
  fail = true;
  await assert.rejects(service.refresh(id), error => !error.message.includes('fixture-secret'));
  assert.equal(store.get(id).usage.remaining, 7);
  assert.equal(downloadOptions.at(-1)?.headersOnly, true);
  fail = false;
  await service.rename(id, '新名称');
  const token = await service.remove(id);
  await service.undo(token);
  assert.equal(store.get(id).name, '新名称');
  await assert.rejects(service.remove('local-original'), /不可删除/);
  resolveDownload = true;
  const pending = service.refresh(id);
  await new Promise(resolve => setImmediate(resolve));
  await service.remove(id); resolveDownload();
  await assert.rejects(pending, /已改变/);
  assert.throws(() => store.get(id));
});
