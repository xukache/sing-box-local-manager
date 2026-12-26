import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';
import { Controller } from '../../src/core/controller.mjs';
import { makeServer } from '../../src/server.mjs';
import { readJson, writeJson } from '../../src/core/config.mjs';
import { WindowsProxy } from '../../src/platform/proxy.mjs';
import {
  beginRestart, finishRestart, readRestart, recoverRestart, watchRestart, RESTART_LIMIT_MS,
} from '../../src/platform/proxy-restart.mjs';

async function fixture(t) {
  const f = await subscriptionHarness(t, { guard: async () => {} });
  const { controller: c, proxy } = f;
  proxy.ownsPort = async port => proxy.owned && port === 23456;
  c.preferences.systemProxy = true;
  await c.start();
  return { ...f, c, baseline: { ...f.calls } };
}

test('kernel restart keeps Windows proxy through readiness, explicit stop restores once', async t => {
  const { c, proxy, calls, baseline } = await fixture(t);
  const clash = c.clash;
  c.clash = async (...args) => {
    assert.equal(proxy.owned, true);
    return clash(...args);
  };
  await c.restart();
  assert.equal(c.phase, 'running');
  assert.equal(calls.proxy, baseline.proxy);
  assert.equal(calls.restored, baseline.restored);
  assert.equal(calls.spawned, baseline.spawned + 1);
  assert.equal(c.restartTicket, null);
  await c.stop();
  assert.equal(proxy.owned, false);
  assert.equal(calls.restored, baseline.restored + 1);
});

test('subscription activation keeps the original proxy journal until explicit shutdown', async t => {
  const { c, importSecond, calls, baseline } = await fixture(t);
  await c.activate(await importSecond());
  assert.equal(calls.restored, baseline.restored);
  assert.equal(calls.proxy, baseline.proxy);
});

test('restart with system proxy disabled never arms or enables it', async t => {
  const { c, calls, baseline } = await fixture(t);
  await c.setProxy(false);
  c.guard = async () => assert.fail('unexpected guard');
  await c.restart();
  assert.equal(calls.proxy, baseline.proxy);
  assert.equal(c.phase, 'running');
});

test('guard startup failure leaves the original child and proxy intact', async t => {
  const { c, proxy } = await fixture(t);
  const before = c.child;
  c.guard = async () => { throw new Error('guard offline'); };
  await assert.rejects(c.restart(), /guard offline/);
  assert.equal(c.child, before);
  assert.equal(proxy.owned, true);
  assert.equal((await readdir(c.runtimeDirectory)).some(n => n.startsWith('proxy-restart-')), false);
});

test('failed kernel validation restores immediately and clears the restart guard', async t => {
  const { c, proxy, calls, baseline } = await fixture(t);
  c.execute = async () => { throw new Error('bad config'); };
  await assert.rejects(c.restart(), /bad config/);
  assert.equal(proxy.owned, false);
  assert.equal(calls.restored, baseline.restored + 1);
  assert.equal(c.child, null);
  assert.equal(c.restartTicket, null);
});

test('externally changed settings during startup are not claimed again', async t => {
  const { c, proxy, calls, baseline } = await fixture(t);
  c.execute = async () => { proxy.owned = false; return {}; };
  proxy.restore = async () => ({ conflict: true, restored: false });
  await c.restart();
  assert.equal(calls.proxy, baseline.proxy);
  assert.equal(proxy.owned, false);
  assert.match(c.proxyWarning, /外部/);
});

test('deadline is enforced even if readiness arrives late', async t => {
  const { c, proxy } = await fixture(t);
  c.execute = async () => { c.restartTicket.deadline = Date.now() - 1; return {}; };
  await assert.rejects(c.restart(), /15 秒/);
  assert.equal(c.child, null);
  assert.equal(proxy.owned, false);
});

test('kernel unexpected exit after restart restores the Windows settings', async t => {
  const { c, proxy } = await fixture(t);
  await c.restart();
  c.child.kill();
  await delay(5);
  await c.lock;
  assert.equal(c.phase, 'error');
  assert.equal(proxy.owned,false);
});

test('manager API hands an active proxy to its successor, including init and startup', async t => {
  const { c, root, calls, proxy, startup, baseline } = await fixture(t);
  await writeJson(c.preferencesPath, c.preferences);
  const { server, token } = makeServer(c);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/exit', {
    method: 'POST', headers: { 'X-Manager-Token': token }, body: '{"restart":true}',
  });
  const { restartId } = await response.json();
  assert.ok(restartId);
  const successor = await new Controller({ root, proxy, startup, execute:c.execute, spawn:c.spawn, probe:c.probe }).init(restartId);
  successor.clash = c.clash;
  await successor.start();
  assert.equal(calls.restored, baseline.restored);
  assert.equal(calls.proxy, baseline.proxy);
  assert.equal(await readRestart(c.runtimeDirectory, restartId), null);
  await successor.stop();
  assert.equal(proxy.owned, false);
});

async function runtimeDir(t) {
  const runtime = await mkdtemp(path.join(tmpdir(),'sb-restart-'));
  t.after(() => rm(runtime, { recursive:true, force:true }));
  return runtime;
}

test('watchdog handles abandoned restart, timeout and late completion exactly once', async t => {
  const runtime = await runtimeDir(t);
  const ticket = await beginRestart(runtime, 23456, async () => {});
  assert.equal(RESTART_LIMIT_MS, 15000);
  await writeJson(path.join(runtime,'proxy-restart-' + ticket.id + '.json'), { port:23456, deadline:Date.now() + 40 });
  let restored = 0;
  const proxy = { restore: async () => { restored++; await delay(20); return {restored:true}; } };
  await watchRestart(runtime, ticket.id, proxy);
  assert.equal(await finishRestart(runtime, ticket.id), false);
  await recoverRestart(runtime, ticket.id, proxy);
  assert.equal(restored, 1);
  await assert.rejects(readRestart(runtime, '../invalid'), /无效/);
});

test('a detached guard can arm and then retire without touching a newer session', async t => {
  const runtime = await runtimeDir(t);
  const ticket = await beginRestart(runtime, 23456);
  assert.equal(await finishRestart(runtime, ticket.id), true);
  const second = await beginRestart(runtime, 23456, async () => {});
  await recoverRestart(runtime, ticket.id, { restore: () => assert.fail('stale guard') });
  assert.deepEqual(await readRestart(runtime, second.id), second);
  await finishRestart(runtime, second.id);
});

test('only an active, matching, externally unchanged Windows journal can be handed off', async t => {
  const runtime = await runtimeDir(t);
  const proxy = new WindowsProxy(runtime, {execute:async()=>assert.fail('real registry call')});
  const empty = Object.fromEntries(['ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','AutoDetect']
    .map(k => [k,{exists:false,kind:'String',value:null}]));
  const expected = { ...empty, ProxyEnable:{exists:true,kind:'DWord',value:1},
    ProxyServer:{exists:true,kind:'String',value:'http=127.0.0.1:23456;https=127.0.0.1:23456'} };
  proxy.readValues = async () => expected;
  for (const phase of ['applying','active']) {
    await writeFile(proxy.journal, JSON.stringify({schema:1,phase,before:empty,expected}));
    assert.equal(await proxy.ownsPort(23456),phase === 'active');
  }
  assert.equal(await proxy.ownsPort(23457),false);
  proxy.readValues = async () => empty;
  assert.equal(await proxy.ownsPort(23456),false);
});

test('conflicting settings before restart do not cause a stop or a proxy rewrite', async t => {
  const { c, proxy, baseline, calls } = await fixture(t);
  const child = c.child;
  proxy.ownsPort = async () => false;
  await assert.rejects(c.restart(), { status: 409 });
  assert.equal(c.child, child);
  assert.equal(calls.restored, baseline.restored);
  assert.equal(calls.proxy, baseline.proxy);
});

test('policy reload does not toggle the system proxy', async t => {
  const { c, calls, baseline } = await fixture(t);
  const next = structuredClone(c.policy);
  next.enabled = true;
  next.enabledSubscriptionIds = [c.store.data.selectedSubscriptionId];
  await c.updatePolicy(next);
  assert.equal(c.phase, 'running');
  assert.equal(calls.spawned, baseline.spawned+1);
  assert.equal(calls.restored, baseline.restored);
  assert.equal(calls.proxy, baseline.proxy);
});

test('completion waits for a simultaneous timeout recovery and never claims success', async t => {
  const runtime = await runtimeDir(t);
  const { id } = await beginRestart(runtime, 23456, async () => {});
  let began;
  const started = new Promise(resolve => { began = resolve; });
  let finished = false;
  const restoring = recoverRestart(runtime, id, {
    restore: async () => { began(); await delay(20); finished = true; return { restored:true }; },
  });
  await started;
  assert.equal(await finishRestart(runtime, id), false);
  assert.ok(finished);
  await restoring;
});

test('cold start cancels abandoned handoff and keeps normal recovery', async t => {
  const { c, root, proxy, startup, calls, baseline } = await fixture(t);
  const id = await c.prepareUpgrade();
  assert.ok(id);
  await new Controller({root, proxy, startup}).init();
  assert.equal(await readRestart(c.runtimeDirectory, id), null);
  assert.equal(calls.restored, baseline.restored + 1);
  assert.equal(proxy.owned, false);
});
