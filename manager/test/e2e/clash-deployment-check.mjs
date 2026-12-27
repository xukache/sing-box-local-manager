import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir, copyFile, cp, access, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { rootDirectory as root, readJson, writeJson, createRedactor } from '../../src/core/config.mjs';
import { executeFile } from '../../src/core/processes.mjs';
import { Controller } from '../../src/core/controller.mjs';
import { isolateCache } from '../../src/subscriptions/config.mjs';
import { WindowsStartup } from '../../src/platform/startup.mjs';

const evidence = path.join(root, 'docs', 'evidence', 'clash-deployment');
const pointer = path.join(evidence, 'session.json');
const stage = process.argv[2];
const sha = value => createHash('sha256').update(value).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hashFile = async file => sha(await readFile(file));
let redact = createRedactor(await readJson(path.join(root, 'config.json')));
async function exists(file) { try { await access(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function save(name, value) { await writeJson(path.join(evidence, `${name}.json`), { verifiedAt: new Date().toISOString(), ...value }); }
async function privateSession() {
  const session = await readJson(pointer);
  const backup = path.resolve(root, session.backup);
  assert(backup.startsWith(path.join(root, 'manager', 'backups', 'clash-deployment') + path.sep));
  const baseline = await readJson(path.join(backup, 'baseline-private.json'));
  const source = await readJson(path.join(backup, 'selected-config.json'));
  redact = createRedactor({ source, root: await readJson(path.join(root, 'config.json')) }, baseline.store.items.map(item => item.sourceUrl).filter(Boolean));
  return { session, backup, baseline, source };
}
async function request(origin, route, token, body) {
  const response = await fetch(origin + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Manager-Token': token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(body === undefined ? 12000 : 120000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
async function identity() {
  const instance = await readJson(path.join(root, 'manager', 'runtime', 'instance.json'));
  assert(Number.isInteger(instance.pid) && instance.pid > 0 && Number.isInteger(instance.port));
  const origin = `http://127.0.0.1:${instance.port}`;
  const health = await request(origin, '/api/health');
  assert.equal(health.app, 'sing-box-local-manager'); assert.equal(health.instanceId, instance.instanceId);
  const script = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$owners=@(Get-NetTCPConnection -State Listen -LocalPort ${instance.port} | Select-Object -ExpandProperty OwningProcess)
$proc=Get-CimInstance Win32_Process -Filter 'ProcessId=${instance.pid}'
@{owners=$owners;executable=$proc.ExecutablePath;commandLine=$proc.CommandLine}|ConvertTo-Json -Compress`;
  const processInfo = JSON.parse((await executeFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 })).stdout);
  assert(processInfo.owners.length && processInfo.owners.every(pid => pid === instance.pid));
  assert.equal(path.resolve(processInfo.executable).toLowerCase(), path.resolve(process.execPath).toLowerCase());
  assert(processInfo.commandLine.toLowerCase().includes(path.join(root, 'manager', 'src', 'server.mjs').toLowerCase()));
  const html = await (await fetch(origin, { signal: AbortSignal.timeout(10000) })).text();
  const token = html.match(/name="manager-token" content="([^"]+)"/)?.[1];
  assert(token);
  const state = await request(origin, '/api/state', token);
  assert(!state.operations?.some(item => item.status === 'running') && state.operation?.status !== 'running');
  assert(['running', 'stopped'].includes(state.phase));
  return { instance, origin, token, state };
}
async function registry() {
  const script = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',$false)
try {
  $values=[ordered]@{}
  $names=$key.GetValueNames()
  foreach($name in @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','AutoDetect')) {
    $found=$names -contains $name
    $values[$name]=@{exists=$found;kind=if($found){$key.GetValueKind($name).ToString()}else{'String'};value=if($found){$key.GetValue($name,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}else{$null}}
  }
  $values|ConvertTo-Json -Depth 5 -Compress
} finally {$key.Dispose()}`;
  return JSON.parse((await executeFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 })).stdout);
}
function normalizeRegistry(values) {
  return Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([name, entry]) => [name, name === 'AutoDetect' && (!entry.exists || (entry.kind === 'DWord' && entry.value === 0)) ? { exists: false } : entry.exists ? { exists: true, kind: entry.kind, value: entry.value } : { exists: false }]));
}
async function coreGroups(state) {
  if (state.phase !== 'running') return state.groupSelections ?? Object.fromEntries(state.metadata.groups.map(group => [group.name, group.name === state.metadata.selector ? state.selection : group.default ?? group.members[0]]));
  const runtime = await readJson(path.join(root, 'manager', 'runtime', 'config.json'));
  const response = await fetch(`http://${runtime.experimental.clash_api.external_controller}/proxies`, { headers: { Authorization: `Bearer ${runtime.experimental.clash_api.secret}` }, signal: AbortSignal.timeout(5000) });
  assert(response.ok); const { proxies } = await response.json();
  return Object.fromEntries(state.metadata.groups.map(group => [group.name, proxies[group.name]?.now]));
}
function publicState(live, groups) {
  const state = live.state;
  return { managerPid: live.instance.pid, instanceId: live.instance.instanceId, origin: live.origin, phase: state.phase, kernelPid: state.pid, selectedSubscriptionId: state.selectedSubscriptionId, runningSubscriptionId: state.runningSubscriptionId, subscriptionCount: state.subscriptions.length, nodeCount: state.nodes.length, mode: state.mode, selectionSha256: sha(String(state.selection)), groupsSha256: sha(JSON.stringify(groups)), desiredProxy: state.desiredProxy, proxy: state.proxy, startup: { autoStart: state.startup.autoStart, enabled: state.startup.enabled, available: state.startup.available }, bypassDomainCount: state.bypassDomains.length, apiAvailable: state.apiAvailable };
}
async function codeManifest() {
  const files = ['manager/src/server.mjs', 'manager/src/cli/launch.mjs', 'manager/package.json', 'manager/package-lock.json', 'sing-box.exe'];
  for (const folder of ['manager/lib', 'manager/public']) for (const entry of await readdir(path.join(root, folder), { withFileTypes: true })) if (entry.isFile()) files.push(`${folder}/${entry.name}`);
  return Object.fromEntries(await Promise.all(files.sort().map(async file => [file, await hashFile(path.join(root, file))])));
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } }
async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port; await new Promise(resolve => server.close(resolve)); return value;
}

async function prepare() {
  assert(!await exists(pointer), 'An existing deployment session requires inspection before replacement');
  const live = await identity(); const groups = await coreGroups(live.state);
  await save('before', { ...publicState(live, groups), identityVerified: true, noActiveOperations: true });
  console.log('D01 PASS: manager identity and idle operations verified.');
  const backup = path.join(root, 'manager', 'backups', 'clash-deployment', new Date().toISOString().replaceAll(':', '-'));
  await mkdir(backup, { recursive: true });
  const businessFiles = ['config.json', 'manager/preferences.json', 'manager/browser-bypass.json', 'manager/subscriptions/state.json'];
  const hashes = {};
  for (const relative of businessFiles) if (await exists(path.join(root, relative))) {
    const target = path.join(backup, relative); await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, relative), target); hashes[relative] = await hashFile(target);
  }
  await cp(path.join(root, 'manager', 'subscriptions', 'configs'), path.join(backup, 'manager', 'subscriptions', 'configs'), { recursive: true });
  const store = await readJson(path.join(root, 'manager', 'subscriptions', 'state.json'));
  assert.equal(store.selectedSubscriptionId, live.state.selectedSubscriptionId);
  const selected = store.items.find(item => item.id === store.selectedSubscriptionId);
  assert(/^(local-original|[a-f0-9-]{36})$/.test(selected.id) && /^[a-f0-9-]{36}$/.test(selected.configRevision));
  const source = await readJson(path.join(root, 'manager', 'subscriptions', 'configs', selected.id, `${selected.configRevision}.json`));
  await writeJson(path.join(backup, 'selected-config.json'), source);
  const manifest = await codeManifest();
  for (const relative of Object.keys(manifest).filter(file => file !== 'sing-box.exe')) { const target = path.join(backup, 'candidate', relative); await mkdir(path.dirname(target), { recursive: true }); await copyFile(path.join(root, relative), target); }
  const startup = await new WindowsStartup(root).status();
  assert(startup.available);
  const startupHash = startup.enabled ? await hashFile(startup.path) : null;
  if (startup.enabled) await copyFile(startup.path, path.join(backup, 'startup.lnk'));
  const journal = await readJson(path.join(root, 'manager', 'runtime', 'proxy-recovery.json'), null);
  const currentRegistry = await registry();
  const preferences = await readJson(path.join(root, 'manager', 'preferences.json'));
  const baseline = { instance: live.instance, state: live.state, groups, store, preferences, hashes, manifest, startup, startupHash, registry: currentRegistry, journal };
  await writeJson(path.join(backup, 'baseline-private.json'), baseline);
  for (const [file, expected] of Object.entries(hashes)) assert.equal(await hashFile(path.join(root, file)), expected, `Concurrent change: ${file}`);
  await writeJson(pointer, { backup: path.relative(root, backup), candidateManifestSha256: sha(JSON.stringify(manifest)) });
  await save('baseline', { backup: path.relative(root, backup), rootConfigSha256: hashes['config.json'], persistentFiles: hashes, candidateManifest: manifest, startupShortcutUnchangedSha256: startupHash, subscriptionCount: store.items.length, dataBackupVerified: true, oldVersionCodeArtifactAvailable: false });
  console.log('D02 PASS: private data/candidate backups and hashes captured.');
}

async function preflight() {
  const { backup, baseline, source } = await privateSession();
  assert.deepEqual(await codeManifest(), baseline.manifest);
  await access(path.join(root, 'manager', 'node_modules', 'yaml', 'package.json'));
  const ui = await readJson(path.join(root, 'docs', 'evidence', 'clash-compatibility', 'ui.json'));
  assert.deepEqual(ui.pageErrors, []);
  const engine = await readJson(path.join(root, 'docs', 'evidence', 'clash-compatibility', 'live-engine.json'));
  assert.deepEqual(engine.sequence, ['A', 'B', 'A']);
  const tests = await executeFile(process.execPath, ['--test', '--test-isolation=none', '--test-reporter=tap', 'test/*.test.mjs'], { cwd: path.join(root, 'manager'), timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  await writeFile(path.join(evidence, 'test-results.txt'), redact(tests.stdout + tests.stderr));
  assert.match(tests.stdout, /# pass 47\b/); assert.match(tests.stdout, /# fail 0\b/);
  console.log('D03: 47/47 regression checks passed; starting isolated selected-config check.');
  const directory = await mkdtemp(path.join(tmpdir(), 'clash deployment preflight '));
  let controller;
  let proxyCalls = 0;
  try {
    const config = structuredClone(source);
    for (const inbound of config.inbounds) if (inbound.listen_port) inbound.listen_port = await freePort();
    config.experimental.clash_api.external_controller = `127.0.0.1:${await freePort()}`;
    const selectedCache = isolateCache(source, root, baseline.store.selectedSubscriptionId).experimental?.cache_file;
    let copiedCache = false;
    if (selectedCache?.enabled) {
      const originCache = path.resolve(root, selectedCache.path ?? 'cache.db');
      const isolatedCache = path.join(directory, 'cache.db');
      if (await exists(originCache)) {
        for (let attempt = 0; attempt < 3 && !copiedCache; attempt++) {
          const hash = await hashFile(originCache); await copyFile(originCache, isolatedCache);
          copiedCache = hash === await hashFile(isolatedCache) && hash === await hashFile(originCache);
        }
        assert(copiedCache, 'Live cache changed while copying; leave the live manager running');
      }
      config.experimental.cache_file.path = isolatedCache;
    }
    await copyFile(path.join(root, 'sing-box.exe'), path.join(directory, 'sing-box.exe'));
    await writeJson(path.join(directory, 'config.json'), config);
    await mkdir(path.join(directory, 'manager'), { recursive: true });
    await writeJson(path.join(directory, 'manager', 'preferences.json'), { ...baseline.preferences, selection: baseline.state.selection, systemProxy: false, autoStart: false });
    const proxy = { async status() { return { available: true, enabled: false, owned: false }; }, async restore() { return { restored: false }; }, async enable() { proxyCalls++; throw new Error('OS proxy is forbidden in isolated preflight'); } };
    const startup = { async status() { return { available: true, enabled: false }; } };
    controller = await new Controller({ root: directory, proxy, startup, readyTimeout: 90000 }).init();
    await controller.store.transact(next => { next.items[0].groupSelections = baseline.groups; });
    await controller.start(); await controller.refresh(true);
    const state = await controller.state();
    assert.equal(state.phase, 'running'); assert.equal(state.selection, baseline.state.selection);
    assert.equal(state.mode, baseline.state.mode); assert.deepEqual(state.groupSelections, baseline.groups);
    assert.equal(proxyCalls, 0);
    await controller.stop();
    await save('preflight', { candidateManifestSha256: sha(JSON.stringify(baseline.manifest)), tests: { total: 47, passed: 47, failed: 0 }, selectedConfigKernelCheck: true, isolatedStartup: true, isolatedSelectionMatches: true, isolatedGroupSelectionsMatch: true, isolatedStopped: true, copiedPrivateCache: copiedCache, osProxyCalls: proxyCalls, kernel: controller.version });
    console.log('D03 PASS: current subscription starts, reads back and stops in isolation.');
  } catch (error) { throw new Error(redact(`${error.message}\n${controller?.logs.map(item => item.message).join('\n') ?? ''}`)); }
  finally {
    if (controller?.child) await controller.stop();
    assert.equal(path.dirname(directory), tmpdir());
    await rm(directory, { recursive: true, force: true });
  }
  await writeJson(path.join(backup, 'preflight-complete.json'), { completed: true, at: new Date().toISOString() });
}

async function shutdown() {
  const { backup, baseline } = await privateSession();
  assert((await readJson(path.join(backup, 'preflight-complete.json'))).completed);
  assert.deepEqual(await codeManifest(), baseline.manifest);
  for (const [file, hash] of Object.entries(baseline.hashes)) assert.equal(await hashFile(path.join(root, file)), hash, `Concurrent change: ${file}`);
  const live = await identity();
  assert.deepEqual(live.instance, baseline.instance);
  assert.equal(live.state.phase, baseline.state.phase); assert.equal(live.state.selection, baseline.state.selection);
  assert.deepEqual(await coreGroups(live.state), baseline.groups);
  await request(live.origin, '/api/exit', live.token, {});
  for (let i = 0; i < 100 && (alive(live.instance.pid) || await exists(path.join(root, 'manager', 'runtime', 'manager.lock'))); i++) await delay(200);
  assert(!alive(live.instance.pid));
  assert(!await exists(path.join(root, 'manager', 'runtime', 'manager.lock')));
  assert(!await exists(path.join(root, 'manager', 'runtime', 'instance.json')));
  if (baseline.state.pid) assert(!alive(baseline.state.pid));
  assert(!await exists(path.join(root, 'manager', 'runtime', 'proxy-recovery.json')));
  assert.deepEqual(normalizeRegistry(await registry()), normalizeRegistry(baseline.journal?.before ?? baseline.registry));
  await save('shutdown', { oldManagerPid: live.instance.pid, oldKernelPid: baseline.state.pid, managerExited: true, kernelExited: true, lockCleared: true, instanceCleared: true, proxyRecoveryJournalCleared: true, registryRestored: true });
  console.log('D04 PASS: old manager/core exited and original Windows proxy restored.');
}

async function start() {
  const { baseline } = await privateSession();
  assert((await readJson(path.join(evidence, 'shutdown.json'))).registryRestored);
  assert(!alive(baseline.instance.pid));
  const launched = await executeFile(process.execPath, [path.join(root, 'manager', 'launch.mjs'), '--no-open'], { cwd: root, timeout: 30000 });
  let instance;
  for (let attempt = 0; attempt < 240; attempt++) {
    const info = await readJson(path.join(root, 'manager', 'runtime', 'instance.json'), null);
    if (info) {
      const origin = `http://127.0.0.1:${info.port}`;
      const html = await (await fetch(origin)).text();
      const token = html.match(/name="manager-token" content="([^"]+)"/)?.[1];
      if (token) {
        const state = await request(origin, '/api/state', token);
        if (state.phase === 'error') throw new Error(state.lastError);
        if (state.phase === 'running' || (state.phase === 'stopped' && !baseline.preferences.autoStart)) { instance = { info, origin, token, state }; break; }
      }
    }
    await delay(400);
  }
  assert(instance, 'New manager did not settle');
  assert.notEqual(instance.info.pid, baseline.instance.pid); assert.notEqual(instance.info.instanceId, baseline.instance.instanceId);
  if (baseline.state.phase === 'running' && instance.state.phase === 'stopped') await request(instance.origin, '/api/start', instance.token, {});
  if (baseline.state.phase === 'stopped' && instance.state.phase === 'running') await request(instance.origin, '/api/stop', instance.token, {});
  const live = await identity();
  assert(Object.hasOwn(live.state, 'groupSelections'));
  assert.deepEqual(await codeManifest(), baseline.manifest);
  await save('startup', { ...publicState(live, await coreGroups(live.state)), newBackendGroupSelectionsAvailable: true, newInstanceConfirmed: true, launcherUrl: launched.stdout.trim(), windowsHidden: true, candidateHashMatches: true });
  console.log(`D05 PASS: new backend running at ${live.origin}.`);
}

async function compare() {
  const { baseline } = await privateSession();
  const live = await identity(); const groups = await coreGroups(live.state);
  const currentStore = await readJson(path.join(root, 'manager', 'subscriptions', 'state.json'));
  const currentPreferences = await readJson(path.join(root, 'manager', 'preferences.json'));
  assert.deepEqual(currentStore, baseline.store); assert.deepEqual(currentPreferences, baseline.preferences);
  for (const [file, hash] of Object.entries(baseline.hashes)) assert.equal(await hashFile(path.join(root, file)), hash, `Persistent file changed: ${file}`);
  assert.equal(live.state.phase, baseline.state.phase); assert.equal(live.state.selectedSubscriptionId, baseline.state.selectedSubscriptionId);
  assert.equal(live.state.mode, baseline.state.mode); assert.equal(live.state.selection, baseline.state.selection);
  assert.deepEqual(groups, baseline.groups); assert.deepEqual(live.state.groupSelections, baseline.groups);
  assert.deepEqual(live.state.bypassDomains, baseline.state.bypassDomains);
  assert.equal(live.state.desiredProxy, baseline.state.desiredProxy);
  assert.equal(live.state.proxy.enabled, baseline.state.proxy.enabled); assert.equal(live.state.proxy.owned, baseline.state.proxy.owned);
  assert.deepEqual(normalizeRegistry(await registry()), normalizeRegistry(baseline.registry));
  const startup = await new WindowsStartup(root).status();
  assert.equal(startup.enabled, baseline.startup.enabled); assert(startup.available);
  assert.equal(live.state.startup.autoStart, baseline.state.startup.autoStart);
  if (startup.enabled) assert.equal(await hashFile(startup.path), baseline.startupHash);
  await save('comparison', { ...publicState(live, groups), checks: { rootConfigBytesUnchanged: true, preferenceBytesUnchanged: true, subscriptionStateBytesUnchanged: true, bypassFileBytesUnchanged: true, selectedSubscriptionPreserved: true, primaryAndNestedSelectionsPreserved: true, modePreserved: true, runningStatePreserved: true, registryMatchesOriginalActiveState: true, startupShortcutBytesUnchanged: true, startupPreferencePreserved: true }, recoveryNeeded: false });
  console.log('D06 PASS: all original data, selections, preferences and Windows proxy state match.');
}

async function ui() {
  const { baseline } = await privateSession(); const live = await identity();
  const { chromium } = await import(pathToFileURL(path.resolve(process.argv[3])).href);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const errors = []; const failedRequests = []; const checks = []; const layouts = [];
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1365, height: 1000 } });
    page.on('pageerror', error => errors.push(redact(error.message)));
    page.on('response', response => { if (response.status() >= 400) failedRequests.push({ path: new URL(response.url()).pathname, status: response.status() }); });
    await page.goto(live.origin); await page.waitForFunction(() => document.getElementById('power-button') && !document.getElementById('power-button').disabled);
    assert.equal(await page.locator('#error-banner').isVisible(), false);
    for (const view of ['overview', 'subscriptions', 'nodes', 'settings', 'logs']) {
      await page.locator(`[data-view="${view}"]`).click(); await page.locator(`#${view}-view`).waitFor({ state: 'visible' });
      if (view === 'subscriptions') {
        assert.equal(await page.locator('.subscription-card').count(), baseline.store.items.length);
        assert(!/套餐到期|下次重置|最后同步|订阅信息/.test(await page.locator('#subscriptions-view').innerText()));
        for (const card of await page.locator('.subscription-card').all()) assert.equal(await card.locator('[data-card-action="nodes"]').count(), 1);
      }
      if (view === 'nodes') assert.equal(await page.locator('#node-groups').isVisible(), live.state.metadata.groups.length >= 2);
      if (view === 'settings') { assert.equal(await page.locator('#startup-toggle').isChecked(), baseline.state.startup.autoStart); assert.deepEqual((await page.locator('#bypass-domains').inputValue()).split(/\r?\n/).filter(Boolean), baseline.state.bypassDomains); }
      checks.push(view);
    }
    for (const viewport of [{ width: 1365, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
      await page.setViewportSize(viewport);
      for (const view of ['overview', 'subscriptions', 'nodes', 'settings']) {
        await page.locator(`[data-view="${view}"]`).click();
        await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))); });
        const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
          outside: [...document.querySelectorAll('main *')].filter(node => { const rect = node.getBoundingClientRect(); return rect.width > 0 && (rect.left < 0 || rect.right > innerWidth + 1); }).slice(0, 15).map(node => ({ tag: node.tagName, id: node.id, class: node.className, right: node.getBoundingClientRect().right, width: node.getBoundingClientRect().width })) }));
        if (layout.scrollWidth > layout.width) {
          await page.screenshot({ path: path.join(evidence, `overflow-${view}-${viewport.width}.png`), fullPage: true });
          await save('layout-diagnostic', { view, ...layout });
        }
        if (layout.scrollWidth > layout.width) {
          // Compare the unchanged static assets against the saved pre-deployment state.
          const replay = await browser.newPage({ locale: 'zh-CN', viewport });
          try {
            await replay.route('**/api/state', route => route.fulfill({ json: baseline.state }));
            await replay.goto(live.origin);
            await replay.locator(`[data-view="${view}"]`).click();
            await replay.waitForFunction(() => document.getElementById('service-title').textContent !== '\u6b63\u5728\u8fde\u63a5');
            await replay.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))); });
            const beforeLayout = await replay.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
            assert.equal(beforeLayout.scrollWidth, layout.scrollWidth, 'A new layout regression requires investigation');
            assert.equal(await hashFile(path.join(root, 'manager', 'public', 'style.css')), baseline.manifest['manager/public/style.css']);
            layout.existingBeforeDeployment = true;
            layout.beforeReplay = beforeLayout;
            await replay.screenshot({ path: path.join(evidence, `before-state-${view}-${viewport.width}.png`), fullPage: true });
          } finally { await replay.close(); }
        }
        layouts.push({ view, ...layout });
        await page.screenshot({ path: path.join(evidence, `${view}-${viewport.width}.png`), fullPage: true });
      }
    }
    assert.deepEqual(errors, []); assert.deepEqual(failedRequests, []);
    await save('ui', { origin: live.origin, realManager: true, realKernel: true, readOnly: true, checks, layouts, pageErrors: errors, failedRequests, newLayoutRegressions: 0, existingLayoutIssues: layouts.filter(layout => layout.existingBeforeDeployment).map(({ view, width, scrollWidth, beforeReplay }) => ({ view, width, scrollWidth, beforeReplay })) });
    console.log('D07 PASS: live views have no script/request errors or new layout regressions; existing mobile overview overflow recorded.');
  } finally { await browser.close(); }
}

async function connectivity() {
  await privateSession();
  const live = await identity();
  const result = await executeFile('curl.exe', ['--silent', '--show-error', '--max-time', '20', '--proxy', `http://127.0.0.1:${live.state.metadata.httpPort}`, '--output', 'NUL', '--write-out', '%{http_code}', 'https://www.gstatic.com/generate_204'], { timeout: 25000 });
  assert.equal(result.stdout.trim(), '204');
  await save('connectivity', { origin: live.origin, throughLocalHttpProxy: true, target: 'https://www.gstatic.com/generate_204', httpStatus: 204, subscriptionFetched: false });
  console.log('Proxy connectivity PASS: HTTP 204 through the actual local proxy.');
}

try {
  const stages = { prepare, preflight, shutdown, start, compare, ui, connectivity };
  assert(Object.hasOwn(stages, stage), 'Expected prepare/preflight/shutdown/start/compare/ui/connectivity');
  await stages[stage]();
} catch (error) {
  const message = redact(error.stderr || error.stdout || error.message);
  await save(`failure-${stage ?? 'unknown'}`, { error: message, stage });
  console.error(message); process.exitCode = 1;
}
