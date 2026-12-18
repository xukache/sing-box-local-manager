import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { rootDirectory, readJson, writeJson } from '../../src/core/config.mjs';
import { executeFile } from '../../src/core/processes.mjs';
import { WindowsProxy } from '../../src/platform/proxy.mjs';

// Explicit opt-in: this check restarts the manager and enables the requested daily setup.
if (!process.argv.includes('--activate')) throw new Error('Use --activate to enable login startup and system proxy.');
const runtime = path.join(rootDirectory, 'manager', 'runtime');
const evidence = path.join(rootDirectory, 'docs', 'evidence');
const source = await readFile(path.join(rootDirectory, 'config.json'));
let origin;
let token;
async function connect() {
  const info = await readJson(path.join(runtime, 'instance.json'), null);
  origin = `http://127.0.0.1:${info.port}`;
  const html = await (await fetch(origin)).text();
  token = html.match(/name="manager-token" content="([^"]+)"/)?.[1];
  assert(token);
  return info;
}
async function api(route, body) {
  const response = await fetch(origin + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Manager-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function ready() {
  for (let attempt = 0; attempt < 240; attempt++) {
    const state = await api('/api/state');
    if (state.phase === 'running') return state;
    if (state.phase === 'error') throw new Error(state.lastError);
    await wait(500);
  }
  throw new Error('Automatic proxy startup timed out.');
}
await connect();
await api('/api/exit', {});
for (let attempt = 0; attempt < 80; attempt++) {
  try { await access(path.join(runtime, 'manager.lock')); } catch { break; }
  await wait(100);
}
await executeFile(process.execPath, [path.join(rootDirectory, 'manager', 'launch.mjs'), '--no-open'], { cwd: rootDirectory, timeout: 30000 });
await connect();
await api('/api/startup', { enabled: true });
await api('/api/proxy', { enabled: true });
await api('/api/start', {});
let state = await ready();
assert.equal(state.proxy.owned, true, state.proxyWarning);
assert.equal(state.startup.enabled, true);
const originalDomains = state.bypassDomains;
const proxy = new WindowsProxy(runtime);
const journal = await readJson(proxy.journal);
try {
  await api('/api/bypass', { domains: [...originalDomains, 'integration.example.invalid'] });
  assert.equal((await api('/api/state')).pid, state.pid);
  assert.deepEqual((await readJson(proxy.journal)).before, journal.before);
  assert((await readJson(proxy.journal)).expected.ProxyOverride.value.includes('integration.example.invalid'));
  await api('/api/bypass', { domains: [] });
  assert.equal((await readJson(proxy.journal)).expected.ProxyOverride.value, '<local>;localhost;127.*;[::1]');
  await assert.rejects(api('/api/bypass', { domains: ['https://bad.example.com'] }));
} finally {
  await api('/api/bypass', { domains: originalDomains });
}
console.log('PASS: native proxy enabled, live domain update, clear, validation and original recovery snapshot retained');
const { stdout } = await executeFile('curl.exe', ['--silent', '--show-error', '--proxy', `http://127.0.0.1:${state.metadata.httpPort}`, '--output', 'NUL', '--write-out', '%{http_code}', '--max-time', '30', 'https://www.gstatic.com/generate_204'], { timeout: 35000 });
assert.equal(stdout.trim(), '204');
console.log('PASS: real HTTPS request through sing-box returned 204');
await api('/api/stop', {});
await assert.rejects(access(proxy.journal));
const status = await proxy.action('status');
assert.equal(status.enabled, Boolean(journal.before.ProxyEnable.exists && journal.before.ProxyEnable.value === 1));
assert.equal(status.server, journal.before.ProxyServer.exists ? journal.before.ProxyServer.value : '');
const restored = await executeFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Internet Settings'); $values=@{}; foreach($name in @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','AutoDetect')) { $found=$k.GetValueNames() -contains $name; $values[$name]=@{exists=$found;kind=if($found){$k.GetValueKind($name).ToString()}else{'String'};value=if($found){$k.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}else{$null}} }; $k.Dispose(); $values | ConvertTo-Json -Depth 5 -Compress`], { timeout: 10000 });
assert.deepEqual(JSON.parse(restored.stdout), journal.before);
console.log('PASS: real stop restored the original proxy and removed recovery journal');
const oldInstance = await connect();
await api('/api/exit', {});
for (let attempt = 0; attempt < 80; attempt++) {
  try { await access(path.join(runtime, 'manager.lock')); } catch { break; }
  await wait(100);
}
// Exercise the same hidden launch command registered in the login shortcut.
await executeFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(rootDirectory, 'manager', 'src', 'platform', 'windows-startup.ps1'), '-Action', 'run', '-NodePath', process.execPath, '-LaunchPath', path.join(rootDirectory, 'manager', 'launch.mjs')], { timeout: 15000 });
for (let attempt = 0; attempt < 100; attempt++) {
  try { await connect(); break; } catch { await wait(200); }
}
state = await ready();
assert.notEqual((await connect()).pid, oldInstance.pid);
assert.equal(state.proxy.owned, true, state.proxyWarning);
assert.deepEqual(state.bypassDomains, originalDomains);
const currentInstance = await connect();
await executeFile(process.execPath, [path.join(rootDirectory, 'manager', 'launch.mjs'), '--no-open'], { cwd: rootDirectory, timeout: 30000 });
assert.equal((await connect()).pid, currentInstance.pid);
assert.equal((await api('/api/state')).pid, state.pid);
assert((await readFile(path.join(rootDirectory, 'config.json'))).equals(source));
console.log('PASS: login entry starts proxy automatically, duplicate launch reuses instance, source unchanged');
await writeJson(path.join(evidence, 'ordinary-user-live.json'), {
  verifiedAt: new Date().toISOString(), origin, phase: state.phase,
  startup: state.startup, proxyOwned: state.proxy.owned, bypassDomains: state.bypassDomains,
  httpsStatus: 204, liveUpdate: true, clearDomains: true, stopRestored: true,
  loginCommandTested: true, duplicateLaunchReused: true, sourceUnchanged: true,
});
console.log(`READY: ${origin}`);
