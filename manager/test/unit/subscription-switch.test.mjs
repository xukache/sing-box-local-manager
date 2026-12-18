import test from 'node:test';
import assert from 'node:assert/strict';
import { writeJson } from '../../src/core/config.mjs';
import { Controller } from '../../src/core/controller.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

test('stopped selection never starts a child and node preferences remain scoped', async t => {
  const { controller, calls, importSecond } = await subscriptionHarness(t);
  const id = await importSecond();
  await controller.select('node B');
  await controller.activate(id);
  assert.equal(calls.spawned, 0);
  await controller.select('node A');
  await controller.activate('local-original');
  assert.equal((await controller.state()).selection, 'node B');
  await controller.activate(id);
  assert.equal((await controller.state()).selection, 'node A');
});
test('running activation commits after readiness and rejects competing commands', async t => {
  const { controller, importSecond } = await subscriptionHarness(t);
  const id = await importSecond(); await controller.start();
  const change = controller.activate(id);
  await assert.rejects(controller.select('node A'), { status: 409 });
  assert.throws(() => controller.startMeasurement(), { status: 409 });
  await change;
  const state = await controller.state();
  assert.equal(state.selectedSubscriptionId, id); assert.equal(state.runningSubscriptionId, id);
  assert.equal(state.operation.status, 'succeeded');
});
test('candidate validation failure leaves original process untouched', async t => {
  const { controller, calls, importSecond } = await subscriptionHarness(t);
  const id = await importSecond(); await controller.start();
  controller.subscriptions.check = async () => { throw new Error('candidate rejected'); };
  await assert.rejects(controller.activate(id), /candidate rejected/);
  assert.equal(calls.killed, 0); assert.equal(controller.phase, 'running');
  assert.equal(controller.store.data.selectedSubscriptionId, 'local-original');
});
test('failed target startup restores old subscription and failed recovery is explicit', async t => {
  const { controller, importSecond } = await subscriptionHarness(t);
  const id = await importSecond(); await controller.start();
  const execute = controller.execute;
  controller.execute = async (...args) => { if (controller.switchOperation?.stage === 'starting') throw new Error('target rejected'); return execute(...args); };
  await assert.rejects(controller.activate(id), /已恢复原订阅/);
  assert.equal(controller.phase, 'running'); assert.equal(controller.store.data.selectedSubscriptionId, 'local-original');
  controller.execute = async () => { throw new Error('recovery rejected'); };
  await assert.rejects(controller.activate(id), /未能恢复/);
  assert.equal(controller.phase, 'error'); assert.equal(controller.child, null);
  assert.equal((await controller.state()).runningSubscriptionId, null);
});
test('failed selected-state commit restores old runtime and retains old disk choice', async t => {
  const { controller, importSecond } = await subscriptionHarness(t);
  const id = await importSecond(); await controller.start();
  const write = controller.store.write;
  controller.store.write = async (file, data) => { if (file === controller.store.file && data.selectedSubscriptionId === id) throw new Error('commit denied'); return write(file, data); };
  await assert.rejects(controller.activate(id), /已恢复原订阅/);
  assert.equal(controller.store.data.selectedSubscriptionId, 'local-original');
  assert.equal(controller.runningSubscriptionId, 'local-original'); assert.equal(controller.phase, 'running');
});
test('interrupted switch resumes the last durable choice on initialization', async t => {
  const { root, controller, proxy, startup, importSecond } = await subscriptionHarness(t);
  const id = await importSecond();
  await writeJson(controller.switchJournal, { oldId: 'local-original', targetId: id });
  const old = await new Controller({ root, proxy, startup }).init();
  assert.equal(old.store.data.selectedSubscriptionId, 'local-original');
  await controller.store.select(id);
  await writeJson(controller.switchJournal, { oldId: 'local-original', targetId: id });
  const committed = await new Controller({ root, proxy, startup }).init();
  assert.equal(committed.store.data.selectedSubscriptionId, id);
  assert.equal(committed.phase, 'stopped');
});
