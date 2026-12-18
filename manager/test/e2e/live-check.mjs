import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { rootDirectory, readJson } from '../../src/core/config.mjs';

const instance = await readJson(path.join(rootDirectory, 'manager', 'runtime', 'instance.json'), null);
if (!instance?.port) throw new Error('请先启动本地管理服务。');
const origin = `http://127.0.0.1:${instance.port}`;
const page = await fetch(origin);
assert.equal(page.status, 200);
const html = await page.text();
const token = html.match(/name="manager-token" content="([^"]+)"/)?.[1];
assert(token);
const api = async (route, body) => {
  const response = await fetch(origin + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Manager-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error);
  return value;
};
const original = await readFile(path.join(rootDirectory, 'config.json'));
const initial = await api('/api/state');
assert.equal(initial.phase, 'stopped', 'Live test requires a stopped proxy.');
try {
  for (const asset of ['/style.css', '/app.js', '/icons.js']) assert.equal((await fetch(origin + asset)).status, 200);
  assert.equal((await fetch(`${origin}/api/state`)).status, 403);
  // Leave Windows proxy settings untouched during this automated test.
  await api('/api/proxy', { enabled: false });
  await api('/api/start', {});
  let state = await api('/api/state');
  assert.equal(state.phase, 'running'); assert.equal(state.apiAvailable, true);
  assert.equal(state.proxy.owned, false);
  console.log('PASS: static assets, protected API, real sing-box startup and readiness');
  await api('/api/mode', { mode: 'global' });
  assert.equal((await api('/api/state')).mode, 'global');
  await api('/api/mode', { mode: 'rule' });
  const automatic = state.metadata.automatic.find(name => state.metadata.members.includes(name));
  await api('/api/select', { name: automatic });
  state = await api('/api/state'); assert.equal(state.selection, automatic);
  console.log('PASS: real mode switching and automatic node-group readback');
  const node = state.nodes.find(item => item.selectable);
  await api('/api/test', { name: node.name });
  const deadline = Date.now() + 15000;
  do {
    await new Promise(resolve => setTimeout(resolve, 150));
    state = await api('/api/state');
  } while (state.measurement.running && Date.now() < deadline);
  assert.equal(state.measurement.running, false); assert.equal(state.measurement.done, 1);
  assert((await api('/api/logs')).entries.length > 0);
  console.log('PASS: real latency-job completion and log retrieval');
  await api('/api/restart', {});
  assert.equal((await api('/api/state')).phase, 'running');
  console.log('PASS: real restart');
} finally {
  await api('/api/stop', {});
  await api('/api/mode', { mode: initial.mode });
  if (initial.selection) await api('/api/select', { name: initial.selection });
  await api('/api/proxy', { enabled: initial.desiredProxy });
}
assert.equal((await api('/api/state')).phase, 'stopped');
assert((await readFile(path.join(rootDirectory, 'config.json'))).equals(original));
console.log('PASS: real stop and unchanged source configuration');
