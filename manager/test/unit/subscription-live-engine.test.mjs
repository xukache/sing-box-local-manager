import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { rootDirectory } from '../../src/core/config.mjs';
import { Controller } from '../../src/core/controller.mjs';
import { executeFile } from '../../src/core/processes.mjs';

async function port() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', error => error ? reject(error) : resolve()));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
test('real sing-box 1.14 checks, starts and switches two isolated subscriptions', { timeout: 30000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sing-box live subscriptions '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = {
    log: { level: 'info' }, dns: { servers: [{ type: 'udp', tag: 'local', server: '223.5.5.5' }] },
    inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 23456 }],
    experimental: { clash_api: { external_controller: '127.0.0.1:23457', secret: '' }, cache_file: { enabled: false } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['fixture'], default: 'fixture' }, { type: 'trojan', tag: 'fixture', server: '192.0.2.1', server_port: 443, password: 'fixture-password', tls: { enabled: true } }],
    route: { final: 'select' },
  };
  source.inbounds[0].listen_port = await port();
  source.experimental.clash_api.external_controller = `127.0.0.1:${await port()}`;
  source.experimental.cache_file.enabled = false;
  source.experimental.clash_api.secret = '';
  const executable = path.join(rootDirectory, 'sing-box.exe');
  await writeFile(path.join(root, 'sing-box.exe'), await readFile(executable));
  const originalBytes = Buffer.from(JSON.stringify(source));
  await writeFile(path.join(root, 'config.json'), originalBytes);
  const proxy = { async status() { return { available: true, enabled: false, owned: false }; }, async restore() { return { restored: false }; }, async enable() {} };
  const startup = { async status() { return { available: true, enabled: false }; }, async set(enabled) { return { available: true, enabled }; } };
  const controller = await new Controller({ root, proxy, startup, execute: executeFile, readyTimeout: 12000 }).init();
  t.after(async () => { if (controller.child) await controller.stop(); });
  const imported = structuredClone(source);
  imported.outbounds = [
    { type: 'selector', tag: 'import-select', outbounds: ['node B'], default: 'node B' },
    { type: 'trojan', tag: 'node B', server: '192.0.2.2', server_port: 443, password: 'second-fixture-password', tls: { enabled: true } },
  ];
  const id = await controller.subscriptions.import({ type: 'file', filename: 'second.json', content: JSON.stringify(imported) });
  assert.equal(controller.store.data.selectedSubscriptionId, 'local-original');
  await controller.start();
  assert.equal(controller.phase, 'running');
  assert.deepEqual((await controller.state()).nodes.map(node => node.name), ['fixture']);
  await controller.activate(id);
  assert.equal(controller.phase, 'running'); assert.equal(controller.runningSubscriptionId, id);
  await controller.select('node B'); await controller.refresh(true);
  const selected = await controller.state();
  assert.deepEqual(selected.nodes.map(node => node.name), ['node B']);
  assert.equal(selected.currentNode, 'node B');
  await controller.activate('local-original');
  assert.equal(controller.runningSubscriptionId, 'local-original');
  await controller.stop();
  assert.deepEqual(await readFile(path.join(root, 'config.json')), originalBytes);
  assert.equal(controller.phase, 'stopped');
  assert.match(controller.version, /^1\.14/);
});
