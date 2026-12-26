import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Controller } from '../../src/core/controller.mjs';
import { discover, runtimeConfig, createRedactor } from '../../src/core/config.mjs';
import { makeServer, startManager } from '../../src/server.mjs';
import { launch } from '../../src/cli/launch.mjs';
import { WindowsProxy } from '../../src/platform/proxy.mjs';
import { loadBrowserBypass, normalizeBypassDomains } from '../../src/platform/bypass.mjs';

function sampleConfig() {
  return {
    dns: { servers: [{ type: 'https', tag: 'local', server: '223.5.5.5' }] },
    inbounds: [{ type: 'socks', tag: 'socks-in', listen: '127.0.0.1', listen_port: 13333 }, { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 13334, set_system_proxy: true }],
    experimental: { clash_api: { external_controller: '127.0.0.1:19090', secret: '' }, cache_file: { enabled: true } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', default: 'urltest', outbounds: ['urltest','节点 A','节点 B'] }, { type: 'urltest', tag: 'urltest', outbounds: ['节点 A','节点 B'] }, { type: 'trojan', tag: '节点 A', server: 'example.invalid', password: 'private-test-credential' }, { type: 'vless', tag: '节点 B', uuid: 'private-test-uuid' }],
    route: { final: 'select' },
  };
}
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'sing-box 测试 '));
  await writeFile(path.join(root, 'config.json'), JSON.stringify(sampleConfig()));
  await writeFile(path.join(root, 'sing-box.exe'), 'fixture');
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function harness(t, overrides = {}) {
  const root = await fixture(t);
  const calls = { check: 0, spawn: 0, kill: 0, enable: 0, restore: 0 };
  const proxy = {
    state: { available: true, enabled: false, owned: false },
    async status() { return this.state; },
    async restore() { calls.restore++; this.state = { available: true, enabled: false, owned: false }; return { restored: true }; },
    async enable() { calls.enable++; this.state = { available: true, enabled: true, owned: true }; },
  };
  let child;
  const startup = {
    enabled: false,
    async status() { return { available: true, enabled: this.enabled }; },
    async set(enabled) { this.enabled = enabled; return this.status(); },
  };
  const controller = await new Controller({ root, proxy, startup,
    execute: async (_executable, args) => { calls.check++; assert.equal(args[0], 'check'); return { stdout: '', stderr: '' }; },
    spawn: () => {
      calls.spawn++; child = new EventEmitter(); child.pid = 12345; child.exitCode = null; child.signalCode = null;
      child.kill = () => { calls.kill++; child.exitCode = 0; queueMicrotask(() => child.emit('close', 0, null)); return true; };
      return child;
    },
    probe: async () => Boolean(child && child.exitCode === null), readyTimeout: 1000, ...overrides,
  }).init();
  let mode = 'rule'; let selected = 'urltest';
  controller.clash = async (route, method = 'GET', body) => {
    if (route === '/version') return { version: 'test-version' };
    if (route === '/configs') { if (method === 'PATCH') mode = body.mode; return { mode }; }
    if (route === '/proxies/select') { if (method === 'PUT') selected = body.name; return { now: selected }; }
    if (route === '/proxies') return { proxies: { select: { now: selected }, urltest: { now: '节点 A' }, '节点 A': { history: [{ delay: 45 }] } } };
    if (route.includes('/delay?')) return { delay: 42 };
    throw new Error('Unexpected test API route');
  };
  t.after(async () => { if (controller.child) await controller.stop(); });
  return { controller, root, proxy, calls, child: () => child };
}

test('discovery exposes metadata without source credentials, including non-ASCII paths', async t => {
  const root = await fixture(t);
  const result = await discover(root);
  assert.equal(result.metadata.httpPort, 13334);
  assert.equal(result.metadata.selector, 'select');
  const safe = JSON.stringify(result.metadata);
  assert(!safe.includes('private-test'));
  assert(!safe.includes('example.invalid'));
  assert.deepEqual(result.metadata.members, ['urltest', '节点 A', '节点 B']);
});
test('runtime configuration preserves source and uses a private controller secret', () => {
  const original = sampleConfig(); const snapshot = JSON.stringify(original);
  const runtime = runtimeConfig(original, 'C:\\项目 目录', 'new-private-secret');
  assert.equal(JSON.stringify(original), snapshot);
  assert.equal(runtime.inbounds[1].set_system_proxy, false);
  assert.equal(runtime.experimental.clash_api.secret, 'new-private-secret');
  assert(path.isAbsolute(runtime.experimental.cache_file.path));
  const routed = runtimeConfig(original, 'C:\\项目 目录', 'new-private-secret', { subscriptionPort: 13335 });
  assert.deepEqual(routed.inbounds.at(-1), { type: 'mixed', tag: 'subscription-in', listen: '127.0.0.1', listen_port: 13335 });
  assert.deepEqual(routed.route.rules, [{ inbound: ['subscription-in'], action: 'route', outbound: 'select' }]);
  assert.equal(JSON.stringify(original), snapshot);
});
test('discover bootstraps config.json from config.example.json on a clean clone', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sb-bootstrap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'sing-box.exe'), '');
  await writeFile(path.join(root, 'config.example.json'), JSON.stringify(sampleConfig()));
  const found = await discover(root);
  assert.equal(found.metadata.httpPort, 13334);
  const created = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
  assert.equal(created.inbounds[1].listen_port, 13334);
});
test('browser bypass handles a missing list and normalizes exact and wildcard domains', async t => {
  const root = await fixture(t);
  assert.equal(await loadBrowserBypass(root), '');
  await mkdir(path.join(root, 'manager'));
  await writeFile(path.join(root, 'manager', 'browser-bypass.json'), JSON.stringify({ domains: [' PORTAL.CORP.EXAMPLE.COM ', '*.corp.example.com', 'portal.corp.example.com'] }));
  assert.equal(await loadBrowserBypass(root), 'portal.corp.example.com;*.corp.example.com');
});
test('browser bypass rejects malformed entries instead of silently changing proxy scope', async t => {
  const root = await fixture(t);
  await mkdir(path.join(root, 'manager'));
  const file = path.join(root, 'manager', 'browser-bypass.json');
  for (const config of [null, {}, { domains: 'corp.example.com' }, { domains: [null] }, ...['https://corp.example.com', 'corp.example.com/path', 'corp.example.com:443', 'corp.example.com;*', '*', ''].map(domain => ({ domains: [domain] }))]) {
    await writeFile(file, JSON.stringify(config));
    await assert.rejects(loadBrowserBypass(root));
  }
});
test('direct domains normalize international names and reject entries that could change proxy scope', () => {
  assert.deepEqual(normalizeBypassDomains([' EXAMPLE.COM ', '*.example.com', 'example.com', '公司.cn']), ['example.com', '*.example.com', 'xn--55qx5d.cn']);
  assert.deepEqual(normalizeBypassDomains([]), []);
  for (const entry of ['*', '*.com;*', 'https://example.com', 'example.com:443', 'example.com/path', '-bad.com', 'bad..com', '<local>', '']) {
    assert.throws(() => normalizeBypassDomains([entry]));
  }
  assert.throws(() => normalizeBypassDomains(Array(201).fill('example.com')));
});
test('direct domain edits apply live without restarting, persist and clear across controller reloads', async t => {
  const { controller, root, proxy, calls } = await harness(t);
  const applied = [];
  const enable = proxy.enable.bind(proxy);
  proxy.enable = async (port, domains) => { applied.push({ port, domains }); await enable(); };
  await controller.setBypass(['corp.example.com', '*.corp.example.com']);
  await controller.start();
  assert.deepEqual(applied.at(-1).domains, ['corp.example.com', '*.corp.example.com']);
  await controller.setBypass([' NEW.EXAMPLE.COM ', '*.new.example.com', 'new.example.com']);
  assert.equal(calls.spawn, 1);
  assert.deepEqual(applied.at(-1), { port: 13334, domains: ['new.example.com', '*.new.example.com'] });
  assert.deepEqual(JSON.parse(await readFile(controller.bypassPath, 'utf8')).domains, ['new.example.com', '*.new.example.com']);
  await assert.rejects(controller.setBypass(['*']));
  assert.deepEqual((await controller.state()).bypassDomains, ['new.example.com', '*.new.example.com']);
  await controller.stop();
  const reloaded = await new Controller({ root, proxy, startup: controller.startup }).init();
  assert.deepEqual(reloaded.bypassDomains, ['new.example.com', '*.new.example.com']);
  await reloaded.setBypass([]);
  assert.equal(await loadBrowserBypass(root), '');
});
test('failed live direct domain update keeps saved domains and restores the old active list', async t => {
  const { controller, proxy } = await harness(t);
  await controller.setBypass(['corp.example.com']);
  await controller.start();
  const applied = [];
  proxy.enable = async (_port, domains) => {
    applied.push(domains);
    if (domains.includes('failure.example.com')) throw new Error('update denied');
  };
  await assert.rejects(controller.setBypass(['failure.example.com']), /update denied/);
  assert.deepEqual(applied, [['failure.example.com'], ['corp.example.com']]);
  assert.deepEqual(controller.bypassDomains, ['corp.example.com']);
  assert.deepEqual(JSON.parse(await readFile(controller.bypassPath, 'utf8')).domains, ['corp.example.com']);
});
test('failed domain file save rolls back live proxy changes', async t => {
  const { controller, proxy, root } = await harness(t);
  await controller.setBypass(['corp.example.com']);
  await controller.start();
  const applied = [];
  proxy.enable = async (_port, domains) => { applied.push(domains); };
  controller.bypassPath = path.join(root, 'manager', 'blocked-directory');
  await mkdir(controller.bypassPath);
  await assert.rejects(controller.setBypass(['new.example.com']));
  assert.deepEqual(applied, [['new.example.com'], ['corp.example.com']]);
  assert.deepEqual(controller.bypassDomains, ['corp.example.com']);
});
test('startup toggle persists automatic startup and reports denied registration without a false success', async t => {
  const { controller, root } = await harness(t);
  await controller.setStartup(true);
  assert.equal((await controller.state()).startup.enabled, true);
  assert.equal(JSON.parse(await readFile(controller.preferencesPath, 'utf8')).autoStart, true);
  const reloaded = await new Controller({ root, proxy: controller.proxy, startup: controller.startup }).init();
  assert.equal(reloaded.preferences.autoStart, true);
  await controller.setStartup(false);
  assert.equal((await controller.state()).startup.enabled, false);
  controller.startup.set = async () => { throw new Error('Startup folder denied'); };
  await assert.rejects(controller.setStartup(true), /denied/);
  assert.equal(controller.preferences.autoStart, false);
});
test('startup registration rolls back if preferences cannot be saved', async t => {
  const { controller, root } = await harness(t);
  controller.preferencesPath = path.join(root, 'manager', 'blocked-preferences');
  await mkdir(controller.preferencesPath, { recursive: true });
  await assert.rejects(controller.setStartup(true));
  assert.equal((await controller.startup.status()).enabled, false);
  assert.equal(controller.preferences.autoStart, false);
});
test('manager startup automatically starts its proxy once, with failures visible', async t => {
  const { controller, root, calls } = await harness(t);
  controller.preferences.autoStart = true;
  const manager = await startManager({ root, controller, port: 0 });
  await controller.lock;
  assert.equal(controller.phase, 'running');
  await controller.start();
  assert.equal(calls.spawn, 1);
  await controller.stop();
  await new Promise(resolve => { manager.server.close(resolve); manager.server.closeAllConnections(); });
  // The close handler asynchronously releases the single-instance files.
  for (let attempt = 0; attempt < 50; attempt++) {
    try { await access(path.join(root, 'manager', 'runtime', 'manager.lock')); }
    catch { break; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
});
test('invalid source JSON and non-loopback inbounds fail without echoing source', async t => {
  const root = await fixture(t);
  await writeFile(path.join(root,'config.json'), '{"password":"never-echo"');
  await assert.rejects(discover(root), error => !error.message.includes('never-echo'));
  const config = sampleConfig(); config.inbounds[0].listen = '0.0.0.0';
  await writeFile(path.join(root,'config.json'), JSON.stringify(config));
  await assert.rejects(discover(root), /127.0.0.1/);
});
test('log redaction removes configured credentials and terminal escapes', () => {
  const redact = createRedactor(sampleConfig());
  assert.equal(redact('\x1b[31mprivate-test-credential private-test-uuid'), '[REDACTED] [REDACTED]');
});
test('log buffer keeps warnings and errors while trimming info', async t => {
  const { controller } = await harness(t);
  controller.log('WARN', '重要警告');
  controller.log('ERROR', '重要错误');
  for (let index = 0; index < 2000; index++) controller.log('INFO', `普通日志 ${index}`);
  assert(controller.logs.some(entry => entry.level === 'ERROR' && entry.message === '重要错误'));
  assert(controller.logs.some(entry => entry.level === 'WARN' && entry.message === '重要警告'));
  assert(controller.logs.filter(entry => entry.level === 'INFO').length <= 600);
  assert(controller.logs.length <= 1200);
  await controller.flushLogs();
});
test('controller logs persist across restarts and stay redacted', async t => {
  const root = await fixture(t);
  const proxy = { async status() { return { available: true, enabled: false, owned: false }; }, async restore() { return { restored: false }; }, async enable() {} };
  const startup = { async status() { return { available: true, enabled: false }; }, async set() { return this.status(); } };
  const first = await new Controller({ root, proxy, startup }).init();
  first.log('ERROR', '第一次运行 private-test-credential');
  await first.flushLogs();
  const second = await new Controller({ root, proxy, startup }).init();
  second.log('ERROR', '第二次运行');
  await second.flushLogs();
  const text = await readFile(path.join(root, 'manager', 'runtime', 'controller.log'), 'utf8');
  assert.match(text, /第一次运行/);
  assert.match(text, /第二次运行/);
  assert(!text.includes('private-test-credential'));
});
test('failed subscription jobs are logged with a redacted error', async t => {
  const { controller } = await harness(t);
  const id = controller.beginJob('import', async () => { throw new Error('订阅服务返回 HTTP 422。'); });
  await controller.operations.find(item => item.id === id).promise;
  assert(controller.logs.some(entry => entry.level === 'ERROR' && /订阅导入失败：订阅服务返回 HTTP 422/.test(entry.message)));
  await controller.flushLogs();
});
test('concurrent starts create only one child; stopping restores proxy and removes runtime copy', async t => {
  const { controller, root, calls } = await harness(t);
  const original = await readFile(path.join(root,'config.json'));
  await Promise.all([controller.start(),controller.start()]);
  assert.equal(calls.spawn, 1); assert.equal(calls.check, 1); assert.equal(calls.enable, 1);
  assert.equal((await controller.state()).phase, 'running');
  const runtime = JSON.parse(await readFile(controller.runtimePath,'utf8'));
  assert.equal(runtime.inbounds[1].set_system_proxy,false);
  await controller.stop();
  assert.equal(calls.kill, 1); assert.equal(controller.phase,'stopped');
  assert.equal((await controller.state()).proxy.owned,false);
  await assert.rejects(access(controller.runtimePath));
  assert((await readFile(path.join(root,'config.json'))).equals(original));
});
test('port conflict does not spawn or terminate an external process', async t => {
  const { controller, calls } = await harness(t, { probe: async () => true });
  await assert.rejects(controller.start(), /已被占用/);
  assert.equal(calls.spawn,0); assert.equal(calls.kill,0);
  assert.equal(controller.phase,'error');
});
test('check failure is redacted and never enables proxy', async t => {
  const { controller, calls } = await harness(t, { execute: async () => { throw Object.assign(new Error('check'), { stderr: 'private-test-credential invalid' }); } });
  await assert.rejects(controller.start(), /REDACTED/);
  assert.equal(calls.spawn,0); assert.equal(calls.enable,0);
  assert(!JSON.stringify(controller.logs).includes('private-test-credential'));
});
test('denied system proxy leaves local service running and its preference can be disabled', async t => {
  const { controller, proxy, calls, root } = await harness(t);
  proxy.enable = async () => { throw new Error('系统代理写入失败'); };
  await controller.start();
  const state = await controller.state();
  assert.equal(calls.kill, 0); assert(controller.child);
  assert.equal(state.phase, 'running'); assert.equal(state.apiAvailable, true);
  assert.equal(state.proxy.owned, false); assert.equal(state.lastError, '');
  assert.match(state.proxyWarning, /本地代理服务仍可使用/);
  await controller.setProxy(false);
  assert.equal(controller.proxyWarning, '');
  assert.equal(JSON.parse(await readFile(path.join(root, 'manager', 'preferences.json'), 'utf8')).systemProxy, false);
  await controller.setProxy(true).then(() => assert.fail('Expected setting failure'), error => assert.match(error.message, /系统代理写入失败/));
  assert.equal(controller.phase, 'running'); assert.equal(controller.preferences.systemProxy, false);
});
test('unrecovered partial proxy changes remain fatal to startup', async t => {
  const { controller, proxy, calls } = await harness(t);
  const restore = proxy.restore.bind(proxy);
  proxy.enable = async () => { throw new Error('partial settings change'); };
  proxy.restore = async () => {
    if (calls.spawn) throw new Error('recovery denied');
    return restore();
  };
  await assert.rejects(controller.start(), /recovery denied/);
  assert.equal(calls.kill, 1); assert.equal(controller.child, null);
  assert.equal(controller.phase, 'error');
});
test('write denial preserves readable proxy state and does not hide pending recovery', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t);
  const actions = [];
  const proxy = new WindowsProxy(root, { execute: async (executable, args) => {
    assert.equal(path.basename(executable).toLowerCase(), 'reg.exe');
    const sub = args[0].toLowerCase();
    actions.push(sub);
    if (sub === 'add' || sub === 'delete') throw Object.assign(new Error('write failed'), { stderr: 'Requested registry access is not allowed.' });
    return { stdout: ['HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '    ProxyEnable    REG_DWORD    0x0'].join('\r\n') };
  } });
  const before = Object.fromEntries(['ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','AutoDetect'].map(name => [name, { exists: false, kind: name === 'ProxyEnable' || name === 'AutoDetect' ? 'DWord' : 'String', value: null }]));
  const expected = structuredClone(before); expected.ProxyEnable = { exists: true, kind: 'DWord', value: 1 };
  // First verify external-change refusal still preserves pending recovery & readable state
  await writeFile(proxy.journal, JSON.stringify({ schema: 1, phase: 'active', before, expected }));
  await assert.rejects(proxy.enable(2334), /changed externally/);
  const state = await proxy.status();
  assert.equal(state.available, true); assert.equal(state.writable, false);
  assert.equal(state.owned, false); assert.equal(state.recoveryPending, true);

  // Now clear journal and verify registry add denial rolls back and preserves readable state
  await rm(proxy.journal, { force: true });
  await assert.rejects(proxy.enable(2334), /Requested registry access/);
  assert.ok(actions.includes('add'));
  assert.ok(actions.includes('query'));
});
test('proxy enable and restore operate purely through reg.exe with atomic journal recovery', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t);
  const runtime = path.join(root, 'manager', 'runtime'); await mkdir(runtime, { recursive: true });
  const reg = new Map([
    ['ProxyEnable', { type: 'REG_DWORD', value: '0x0' }],
    ['ProxyServer', { type: 'REG_SZ', value: 'http=127.0.0.1:9999' }],
  ]);
  const formatReg = () => [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    ...[...reg.entries()].map(([k, v]) => `    ${k}    ${v.type}    ${v.value}`),
  ].join('\r\n');
  const proxy = new WindowsProxy(runtime, { execute: async (executable, args) => {
    if (path.basename(executable).toLowerCase() !== 'reg.exe') throw new Error('must only use reg.exe without PowerShell or csc.exe');
    const sub = args[0].toLowerCase();
    if (sub === 'query') return { stdout: formatReg() };
    if (sub === 'add') {
      const name = args[args.indexOf('/v') + 1];
      const type = args[args.indexOf('/t') + 1];
      const val = args[args.indexOf('/d') + 1];
      reg.set(name, { type, value: type === 'REG_DWORD' ? `0x${Number(val).toString(16)}` : val });
      return { stdout: 'The operation completed successfully.' };
    }
    if (sub === 'delete') {
      reg.delete(args[args.indexOf('/v') + 1]);
      return { stdout: 'The operation completed successfully.' };
    }
    throw new Error(`unexpected reg subcommand: ${sub}`);
  } });

  const enabled = await proxy.enable(2334, ['corp.example.com']);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.owned, true);
  assert.equal(enabled.recoveryPending, true);
  assert.equal(reg.get('ProxyServer').value, 'http=127.0.0.1:2334;https=127.0.0.1:2334');
  assert.equal(reg.get('ProxyOverride').value, '<local>;localhost;127.*;[::1];corp.example.com');

  const restored = await proxy.restore();
  assert.equal(restored.restored, true);
  assert.equal(restored.conflict, false);
  assert.equal(restored.enabled, false);
  assert.equal(restored.recoveryPending, false);
  assert.equal(reg.get('ProxyServer').value, 'http=127.0.0.1:9999');
  assert.equal(reg.has('ProxyOverride'), false);
});
test('proxy status reads current-user registry through reg.exe and checks the recovery journal', { skip: process.platform !== 'win32' }, async t => {
  const root = await fixture(t);
  const runtime = path.join(root, 'manager', 'runtime'); await mkdir(runtime, { recursive: true });
  const expected = {
    ProxyEnable: { exists: true, kind: 'DWord', value: 1 },
    ProxyServer: { exists: true, kind: 'String', value: 'http=127.0.0.1:2334;https=127.0.0.1:2334' },
    ProxyOverride: { exists: true, kind: 'String', value: '<local>;localhost;127.*;[::1]' },
    AutoConfigURL: { exists: false, kind: 'String', value: null },
    AutoDetect: { exists: true, kind: 'DWord', value: 0 },
  };
  await writeFile(path.join(runtime, 'proxy-recovery.json'), JSON.stringify({ schema: 1, phase: 'active', before: expected, expected }));
  const commands = [];
  const proxy = new WindowsProxy(runtime, { execute: async (executable, args) => {
    commands.push({ executable, args });
    if (path.basename(executable).toLowerCase() !== 'reg.exe') throw new Error('status must not start PowerShell');
    return { stdout: [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      '    ProxyEnable    REG_DWORD    0x1',
      '    ProxyServer    REG_SZ    http=127.0.0.1:2334;https=127.0.0.1:2334',
      '    ProxyOverride    REG_SZ    <local>;localhost;127.*;[::1]',
      '    AutoDetect    REG_DWORD    0x0',
    ].join('\r\n') };
  } });
  const state = await proxy.status();
  assert.equal(commands.length, 1);
  assert.equal(path.basename(commands[0].executable).toLowerCase(), 'reg.exe');
  assert.deepEqual(commands[0].args.slice(0, 2), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']);
  assert.equal(state.available, true); assert.equal(state.enabled, true); assert.equal(state.owned, true);
  assert.equal(state.recoveryPending, true); assert.equal(state.server, expected.ProxyServer.value);
});
test('unexpected child exit restores proxy and reports failure', async t => {
  const { controller, child, proxy } = await harness(t);
  await controller.start();
  child().exitCode = 7; child().emit('close',7,null);
  await controller.lock;
  assert.equal(controller.phase,'error'); assert.equal(controller.child,null);
  assert.equal(proxy.state.owned,false); assert.match(controller.lastError,/意外退出/);
});
test('failure terminating a child still restores system proxy and prevents a second process', async t => {
  const { controller, child, proxy, calls } = await harness(t);
  await controller.start();
  const originalKill = child().kill;
  child().kill = () => { throw new Error('termination denied'); };
  await assert.rejects(controller.stop(),/termination denied/);
  assert.equal(proxy.state.owned,false);
  await assert.rejects(controller.start(),/尚未退出/);
  assert.equal(calls.spawn,1);
  child().kill = originalKill;
  await controller.stop();
});
test('mode and node selection are read back and saved, with invalid choices rejected', async t => {
  const { controller, root } = await harness(t);
  await controller.start();
  await controller.setMode('direct'); await controller.select('节点 B');
  const state = await controller.state();
  assert.equal(state.mode,'direct'); assert.equal(state.selection,'节点 B');
  const prefs = JSON.parse(await readFile(path.join(root,'manager','preferences.json'),'utf8'));
  assert.equal(prefs.selection,'节点 B');
  await assert.rejects(controller.select('unknown'),/不属于/);
  await assert.rejects(controller.setMode('invalid'),/无效/);
});
test('failed latest delay does not reuse a previously successful history value', async t => {
  const { controller } = await harness(t);
  await controller.start(); await controller.refresh(true);
  controller.measurements.set('节点 A', {delay:null,error:'超时或不可达'});
  const state = await controller.state();
  assert.equal(state.nodes[0].delay,null); assert.equal(state.nodes[0].error,'超时或不可达');
});
test('delay test rejects unknown nodes and overlapping jobs', async t => {
  const { controller } = await harness(t);
  assert.throws(()=>controller.startMeasurement(),/先启动/);
  await controller.start();
  assert.throws(()=>controller.startMeasurement('unknown'),/未知/);
  controller.startMeasurement();
  assert.throws(()=>controller.startMeasurement(),/正在进行/);
  await controller.measurementPromise;
  assert.equal(controller.measurement.done,2);
  assert.equal((await controller.state()).nodes[0].delay,42);
});
test('local HTTP server enforces tokens, origins, fixed static paths and request size', async t => {
  const { controller } = await harness(t);
  const {server,token} = makeServer(controller);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  assert.equal(page.status,200); assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const html = await page.text();
  assert(html.includes(token));
  assert(html.includes('href="/favicon-32.png"'));
  assert(html.includes('src="/logo.png"'));
  const logoRes = await fetch(`${origin}/logo.png`);
  assert.equal(logoRes.status, 200); assert.equal(logoRes.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await logoRes.arrayBuffer()).readUInt32BE(0), 0x89504e47);
  const fav32Res = await fetch(`${origin}/favicon-32.png`);
  assert.equal(fav32Res.status, 200); assert.equal(fav32Res.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await fav32Res.arrayBuffer()).readUInt32BE(0), 0x89504e47);
  const icoRes = await fetch(`${origin}/favicon.ico`);
  assert.equal(icoRes.status, 200); assert.equal(icoRes.headers.get('content-type'), 'image/x-icon');
  assert.equal(Buffer.from(await icoRes.arrayBuffer()).readUInt32LE(0), 0x00010000);
  assert.equal((await fetch(`${origin}/api/state`)).status,403);
  assert.equal((await fetch(`${origin}/api/state`,{headers:{'X-Manager-Token':token}})).status,200);
  assert.equal((await fetch(`${origin}/api/start`,{method:'POST',headers:{'X-Manager-Token':token,Origin:'https://attacker.invalid'},body:'{}'})).status,403);
  assert.equal((await fetch(`${origin}/manager/runtime/config.json`)).status,404);
  assert.equal((await fetch(`${origin}/api/mode`,{method:'POST',headers:{'X-Manager-Token':token},body:JSON.stringify({value:'x'.repeat(9000)})})).status,413);
  const post = (route, body, withToken = true) => fetch(`${origin}${route}`, { method: 'POST', headers: withToken ? { 'X-Manager-Token': token } : {}, body: JSON.stringify(body) });
  assert.equal((await post('/api/bypass', { domains: ['corp.example.com'] }, false)).status, 403);
  assert.equal((await post('/api/startup', { enabled: 'yes' })).status, 400);
  assert.equal((await post('/api/bypass', { domains: ['*'] })).status, 400);
  assert.equal((await post('/api/bypass', { domains: ['corp.example.com', '*.corp.example.com'] })).status, 200);
  assert.equal((await post('/api/startup', { enabled: true })).status, 200);
  const state = await (await fetch(`${origin}/api/state`, { headers: { 'X-Manager-Token': token } })).json();
  assert.deepEqual(state.bypassDomains, ['corp.example.com', '*.corp.example.com']);
  assert.equal(state.startup.enabled, true);
  const health = await (await fetch(`${origin}/api/health`)).json();
  assert.equal(health.app,'sing-box-local-manager'); assert(!JSON.stringify(health).includes(token));
});
test('launch --restart gracefully exits existing manager and starts a new instance', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'sb-launch-restart-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stubServer = path.join(root, 'stub-server.mjs');
  const serverModule = new URL('../../src/server.mjs', import.meta.url).href;
  await writeFile(stubServer, `
    import { startManager } from ${JSON.stringify(serverModule)};
    const controller = {
      preferences: { autoStart: false },
      operations: [],
      async stop() {},
      async flushLogs() {},
      redact: String,
    };
    await startManager({ root: ${JSON.stringify(root)}, port: 0, controller });
  `);
  const first = await launch({ root, serverPath: stubServer, noOpen: true, restart: false });
  t.after(() => { try { process.kill(first.pid); } catch {} });
  const reused = await launch({ root, serverPath: stubServer, noOpen: true, restart: false });
  assert.equal(reused.pid, first.pid);
  assert.equal(reused.instanceId, first.instanceId);
  const restarted = await launch({ root, serverPath: stubServer, noOpen: true, restart: true });
  t.after(() => { try { process.kill(restarted.pid); } catch {} });
  assert.notEqual(restarted.pid, first.pid);
  assert.notEqual(restarted.instanceId, first.instanceId);
  // Gracefully stop the second stub server
  const page = await (await fetch(`http://127.0.0.1:${restarted.port}/`)).text();
  const token = /<meta\s+name="manager-token"\s+content="([^"]+)"/i.exec(page)[1];
  await fetch(`http://127.0.0.1:${restarted.port}/api/exit`, { method: 'POST', headers: { 'X-Manager-Token': token }, body: '{}' });
  for (let i = 0; i < 40; i++) {
    try { process.kill(restarted.pid, 0); await new Promise(r => setTimeout(r, 100)); }
    catch { break; }
  }
});
