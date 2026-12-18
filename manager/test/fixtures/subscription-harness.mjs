import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Controller } from '../../src/core/controller.mjs';

export function sampleSource() {
  return { inbounds: [{ type: 'mixed', listen: '127.0.0.1', listen_port: 23456 }], experimental: { clash_api: { external_controller: '127.0.0.1:23457' }, cache_file: { enabled: true } }, outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['node A', 'node B'], default: 'node A' }, ...['node A', 'node B'].map(tag => ({ type: 'trojan', tag, server: '192.0.2.1', server_port: 443, password: 'fixture-password', tls: { enabled: true } }))], route: { final: 'select' } };
}
export async function subscriptionHarness(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'subscription controller '));
  await writeFile(path.join(root, 'config.json'), JSON.stringify(sampleSource()));
  await writeFile(path.join(root, 'sing-box.exe'), 'fixture');
  let child; let selected = 'node A'; let mode = 'rule';
  const calls = { spawned: 0, killed: 0, proxy: 0, restored: 0 };
  const proxy = { async status() { return { available: true, enabled: this.owned ?? false, owned: this.owned ?? false }; }, async enable() { this.owned = true; calls.proxy++; }, async restore() { this.owned = false; calls.restored++; return { restored: true }; } };
  const startup = { async status() { return { available: true, enabled: false }; }, async set(enabled) { return { available: true, enabled }; } };
  const controller = await new Controller({ root, proxy, startup, readyTimeout: 1000,
    execute: async () => ({}),
    spawn: () => { child = new EventEmitter(); child.pid = 1000 + ++calls.spawned; child.exitCode = null; child.signalCode = null; child.kill = () => { calls.killed++; child.exitCode = 0; queueMicrotask(() => child.emit('close', 0)); }; return child; },
    probe: async () => Boolean(child && child.exitCode === null), ...options,
  }).init();
  controller.clash = async (route, method = 'GET', body) => {
    if (route === '/version') return { version: 'fixture' };
    if (route === '/configs') { if (method === 'PATCH') mode = body.mode; return { mode }; }
    if (route.startsWith('/proxies/') && !route.includes('/delay?')) { if (method === 'PUT') selected = body.name; return { now: selected }; }
    if (route === '/proxies') return { proxies: { [controller.config.metadata.selector]: { now: selected }, 'subscription-auto': { now: 'node A' } } };
    if (route.includes('/delay?')) return { delay: 42 };
    throw new Error('Unknown fixture route');
  };
  t.after(async () => { if (controller.child) await controller.stop(); await rm(root, { recursive: true, force: true }); });
  return { root, controller, proxy, startup, calls, importSecond: () => controller.subscriptions.import({ type: 'file', content: JSON.stringify(sampleSource()), filename: 'second.json' }) };
}
