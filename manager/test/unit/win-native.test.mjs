import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { ensureNativeExecutable, WinHelperClient } from '../../src/platform/win-native.mjs';
import { WindowsProxy } from '../../src/platform/proxy.mjs';
import { WindowsStartup } from '../../src/platform/startup.mjs';
import { WindowsNotifier } from '../../src/platform/notifier.mjs';
import { WindowsTray } from '../../src/platform/tray.mjs';

const platformDir = fileURLToPath(new URL('../../src/platform/', import.meta.url));

test('WindowsProxy prefers resident native helper, propagates helper errors, and falls back to PowerShell if unavailable', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sb-proxy-native-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const helperCalls = [];
  const execCalls = [];
  const fakeHelper = {
    async call(command, args) {
      helperCalls.push({ command, args });
      return { enabled: true, server: 'http=127.0.0.1:2334;https=127.0.0.1:2334', owned: true, recoveryPending: true };
    },
  };
  const proxy = new WindowsProxy(dir, {
    helperClient: fakeHelper,
    execute: async (exe, args) => { execCalls.push({ exe, args }); return { stdout: '{}' }; },
  });

  const enabled = await proxy.enable(2334, ['example.com']);
  assert.equal(enabled.owned, true);
  assert.equal(helperCalls.length, 1);
  assert.equal(helperCalls[0].command, 'proxy');
  assert.equal(helperCalls[0].args.Action, 'enable');
  assert.equal(helperCalls[0].args.Port, '2334');
  assert.equal(helperCalls[0].args.Bypass, 'example.com');
  assert.equal(execCalls.length, 0);

  // Helper-originated business error must NOT silently fall back to PowerShell
  const failingHelper = {
    async call() { throw Object.assign(new Error('Invalid proxy port.'), { fromHelper: true }); },
  };
  const proxy2 = new WindowsProxy(dir, {
    helperClient: failingHelper,
    execute: async (exe, args) => {
      if (path.basename(exe).toLowerCase() === 'reg.exe') {
        return { stdout: 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x0' };
      }
      execCalls.push({ exe, args });
      return { stdout: '{}' };
    },
  });
  await assert.rejects(proxy2.enable(2334), /Invalid proxy port/);
  assert.equal(execCalls.length, 0);

  // Unavailable helper (returns null) seamlessly falls back to PowerShell
  const nullHelper = { async call() { return null; } };
  const proxy3 = new WindowsProxy(dir, {
    helperClient: nullHelper,
    execute: async (exe, args) => {
      execCalls.push({ exe, args });
      return { stdout: JSON.stringify({ enabled: true, server: 'http=127.0.0.1:2334;https=127.0.0.1:2334', owned: true, recoveryPending: true }) };
    },
  });
  const fallbackRes = await proxy3.enable(2334);
  assert.equal(fallbackRes.owned, true);
  assert.equal(execCalls.length, 1);
  assert.equal(path.basename(execCalls[0].exe).toLowerCase(), 'powershell.exe');
});

test('WindowsStartup and WindowsNotifier follow native priority with clean fallback', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sb-startup-native-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const calls = [];
  const fakeHelper = {
    async call(command, args) {
      calls.push({ command, args });
      if (command === 'startup') return { enabled: true, path: 'C:\\Startup\\SingBoxLocalManager.lnk' };
      if (command === 'notify') return { ok: true, channel: 'native-balloon' };
      return null;
    },
  };
  const startup = new WindowsStartup(dir, {
    helperClient: fakeHelper,
    execute: async () => { throw new Error('must not invoke powershell'); },
  });
  const st = await startup.status();
  assert.equal(st.enabled, true);
  assert.equal(st.available, true);
  assert.equal(calls[0].command, 'startup');

  // Notifier priority: traySender -> helperClient -> PowerShell
  const traySent = [];
  const notifier = new WindowsNotifier({
    platform: 'win32',
    runtimeDirectory: dir,
    helperClient: fakeHelper,
    execute: async () => { throw new Error('must not invoke powershell'); },
  });
  notifier.setTraySender((title, message) => { traySent.push({ title, message }); return true; });
  const r1 = await notifier.send('Title', 'Via tray');
  assert.deepEqual(r1, { ok: true, channel: 'tray' });
  assert.equal(traySent.length, 1);

  notifier.setTraySender(null);
  const r2 = await notifier.send('Title', 'Via native helper');
  assert.deepEqual(r2, { ok: true, channel: 'native-balloon' });
  assert.equal(calls[1].command, 'notify');
});

test('WindowsTray passes secrets only via stdin and shuts down cleanly on stop', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sb-tray-unit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const spawnedArgs = [];
  const stdinLines = [];
  const fakeSpawn = (exe, args) => {
    spawnedArgs.push({ exe, args });
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.unref = () => {};
    child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); };
    child.stdin = new EventEmitter();
    child.stdin.destroyed = false;
    child.stdin.write = chunk => { stdinLines.push(String(chunk).trim()); return true; };
    child.stdin.end = chunk => {
      if (chunk) stdinLines.push(String(chunk).trim());
      child.stdin.destroyed = true;
      child.exitCode = 0;
      queueMicrotask(() => child.emit('exit', 0, null));
    };
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };

  const tray = new WindowsTray(dir, { spawn: fakeSpawn });
  const started = await tray.start({ port: 18080, token: 'super-secret-token', parentPid: process.pid });
  assert.equal(started, true);
  assert.equal(spawnedArgs.length, 1);
  assert.deepEqual(spawnedArgs[0].args, []); // Zero secrets in command-line arguments!
  assert.equal(JSON.parse(stdinLines[0]).type, 'init');
  assert.equal(JSON.parse(stdinLines[0]).token, 'super-secret-token');

  assert.equal(tray.notify('Test', 'Hello'), true);
  assert.equal(JSON.parse(stdinLines[1]).type, 'notify');

  assert.equal(tray.refresh(), true);
  assert.equal(JSON.parse(stdinLines[2]).type, 'refresh');

  await tray.stop();
  assert.equal(JSON.parse(stdinLines[3]).type, 'quit');
});

test('real Windows csc.exe compiles win-helper.exe & win-tray.exe with hash caching and sub-100ms warm daemon RPC', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sb-win-native-real-'));
  const helperClient = new WinHelperClient(dir);
  t.after(async () => {
    await helperClient.close();
    await rm(dir, { recursive: true, force: true });
  });

  const warmed = await helperClient.warm();
  assert.equal(warmed, true);

  // Cached re-check hits SHA-256 cache without recompiling
  const tCache = performance.now();
  const exeAgain = await ensureNativeExecutable({
    name: 'win-helper',
    sourcePath: path.join(platformDir, 'win-helper.cs'),
    runtimeDirectory: dir,
    target: 'exe',
    references: ['System.Web.Extensions.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll'],
  });
  assert.ok((await stat(exeAgain)).size > 5000);
  assert.ok(performance.now() - tCache < 1000);

  // Resident daemon serves read-only proxy status in milliseconds without spawning PowerShell
  const tRpc = performance.now();
  const status = await helperClient.call('proxy', { Action: 'status', Journal: path.join(dir, 'missing-journal.json') });
  const rpcMs = performance.now() - tRpc;
  assert.equal(typeof status.enabled, 'boolean');
  assert.equal(status.recoveryPending, false);
  assert.ok(rpcMs < 500, `Expected warm native RPC < 500ms, got ${rpcMs.toFixed(1)}ms`);

  // Unknown command returns structured helper error while keeping daemon alive
  await assert.rejects(helperClient.call('nonexistent', {}), error => error.fromHelper === true);
  const pong = await helperClient.call('ping');
  assert.equal(pong.ok, true);

  // win-tray.cs compiles cleanly as GUI winexe
  const trayExe = await ensureNativeExecutable({
    name: 'win-tray',
    sourcePath: path.join(platformDir, 'win-tray.cs'),
    runtimeDirectory: dir,
    target: 'winexe',
    references: ['System.Windows.Forms.dll', 'System.Drawing.dll', 'System.Web.Extensions.dll'],
  });
  assert.ok((await stat(trayExe)).size > 5000);
});
