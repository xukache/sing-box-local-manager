import assert from 'node:assert/strict';
import { readFile, mkdir, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rootDirectory as root, readJson, writeJson } from '../../src/core/config.mjs';

const stage = process.argv[2];
assert(['before', 'after'].includes(stage));
const { chromium } = await import(pathToFileURL(path.resolve(process.argv[3])).href);
const evidence = path.join(root, 'docs', 'evidence', 'mobile-overview');
const pointer = path.join(evidence, 'session.json');
const sha = value => createHash('sha256').update(value).digest('hex');
const hashFile = async file => sha(await readFile(file));
await mkdir(evidence, { recursive: true });

async function live() {
  const instance = await readJson(path.join(root, 'manager', 'runtime', 'instance.json'));
  const origin = `http://127.0.0.1:${instance.port}`;
  const health = await (await fetch(origin + '/api/health')).json();
  assert.equal(health.app, 'sing-box-local-manager'); assert.equal(health.instanceId, instance.instanceId);
  const html = await (await fetch(origin)).text();
  const token = html.match(/name="manager-token" content="([^"]+)"/)?.[1];
  assert(token);
  const response = await fetch(origin + '/api/state', { headers: { 'X-Manager-Token': token } });
  assert(response.ok);
  return { instance, origin, state: await response.json() };
}
async function fingerprints(value) {
  const files = ['config.json', 'manager/preferences.json', 'manager/browser-bypass.json', 'manager/subscriptions/state.json'];
  return {
    files: Object.fromEntries(await Promise.all(files.map(async file => [file, await hashFile(path.join(root, file))]))),
    managerPid: value.instance.pid, instanceId: value.instance.instanceId, kernelPid: value.state.pid,
    phase: value.state.phase, startedAt: value.state.startedAt, selectedSubscriptionId: value.state.selectedSubscriptionId,
    selectionSha256: sha(String(value.state.selection)), groupsSha256: sha(JSON.stringify(value.state.groupSelections)),
    mode: value.state.mode, desiredProxy: value.state.desiredProxy,
    proxy: { owned: value.state.proxy.owned, enabled: value.state.proxy.enabled, available: value.state.proxy.available },
    startup: { autoStart: value.state.startup.autoStart, enabled: value.state.startup.enabled },
  };
}
const current = await live();
let session;
if (stage === 'before') {
  const backup = path.join(root, 'manager', 'backups', 'mobile-overview', new Date().toISOString().replaceAll(':', '-'));
  await mkdir(backup, { recursive: true });
  await writeJson(path.join(backup, 'state.json'), current.state);
  await copyFile(path.join(root, 'manager', 'public', 'style.css'), path.join(backup, 'style.css'));
  session = { backup: path.relative(root, backup), origin: current.origin, baseline: await fingerprints(current), cssBeforeSha256: await hashFile(path.join(backup, 'style.css')) };
  await writeJson(pointer, session);
} else session = await readJson(pointer);
const backup = path.resolve(root, session.backup);
assert(backup.startsWith(path.join(root, 'manager', 'backups', 'mobile-overview') + path.sep));
const savedState = await readJson(path.join(backup, 'state.json'));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const pageErrors = []; const requestErrors = []; const postAttempts = []; const layouts = []; const regressions = [];
const viewports = [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 1365, height: 1000 }];
const phases = ['running', 'stopped', 'starting', 'stopping'];

function events(page) {
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', response => { if (response.status() >= 400) requestErrors.push({ path: new URL(response.url()).pathname, status: response.status() }); });
}
async function guard(page, state) {
  await page.route('**/api/**', async route => {
    if (route.request().method() !== 'GET') { postAttempts.push(new URL(route.request().url()).pathname); return route.abort(); }
    if (state && new URL(route.request().url()).pathname === '/api/state') return route.fulfill({ json: state });
    return route.continue();
  });
}
async function settle(page) {
  await page.waitForFunction(() => document.getElementById('service-title').textContent !== '\u6b63\u5728\u8fde\u63a5');
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))); });
}
async function measure(page) {
  return page.evaluate(() => {
    const rect = selector => {
      const element = document.querySelector(selector); const box = element.getBoundingClientRect();
      return Object.fromEntries(['left', 'right', 'top', 'bottom', 'width', 'height'].map(key => [key, Math.round(box[key] * 100) / 100]));
    };
    const power = document.getElementById('power-button'); const restart = document.getElementById('restart-button');
    const range = document.createRange(); range.selectNodeContents(power.querySelector('span'));
    const text = range.getBoundingClientRect(); const box = power.getBoundingClientRect();
    return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, service: rect('.service-band'), actions: rect('.service-actions'), power: rect('#power-button'), restart: rect('#restart-button'),
      powerDisabled: power.disabled, restartDisabled: restart.disabled,
      textFits: text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom,
      overflowX: getComputedStyle(document.documentElement).overflowX, bodyOverflowX: getComputedStyle(document.body).overflowX };
  });
}
function assertLayout(layout) {
  assert(layout.scrollWidth <= layout.width, JSON.stringify(layout));
  for (const key of ['actions', 'power', 'restart']) assert(layout[key].left >= 0 && layout[key].right <= layout.width + 0.5, `${key} outside viewport`);
  assert(layout.power.right <= layout.restart.left || layout.power.bottom <= layout.restart.top, 'Buttons overlap');
  assert(layout.textFits, 'Button text exceeds button bounds');
  assert(!['hidden', 'clip'].includes(layout.overflowX) && !['hidden', 'clip'].includes(layout.bodyOverflowX), 'Overflow must not be concealed');
}

try {
  for (const viewport of viewports) for (const phase of phases) {
    const page = await browser.newPage({ locale: 'zh-CN', viewport }); events(page);
    try {
      const state = structuredClone(savedState);
      state.phase = phase; state.pid = phase === 'stopped' ? null : savedState.pid ?? 1234;
      state.startedAt = phase === 'running' ? Date.now() - 120000 : null;
      state.lastError = ''; state.proxyWarning = ''; state.apiAvailable = phase === 'running';
      state.runningSubscriptionId = phase === 'running' ? state.selectedSubscriptionId : null;
      state.operations = []; state.operation = null;
      await guard(page, state); await page.goto(current.origin); await settle(page);
      const layout = { phase, ...await measure(page) }; layouts.push(layout);
      assert.equal(layout.powerDisabled, ['starting', 'stopping'].includes(phase));
      assert.equal(layout.restartDisabled, phase !== 'running');
      if (stage === 'after') {
        assertLayout(layout);
        if (viewport.width === 1365) {
          const before = await readJson(path.join(evidence, 'before.json'));
          const original = before.layouts.find(item => item.phase === phase && item.width === viewport.width);
          for (const key of ['service', 'actions', 'power', 'restart']) assert.deepEqual(layout[key], original[key], `Desktop changed: ${phase}/${key}`);
        }
        if (phase === 'running' || phase === 'stopped') {
          await page.locator('#power-button').focus();
          assert(await page.locator('#power-button').evaluate(element => element === document.activeElement));
          assert.equal(await page.locator('#power-button').evaluate(element => getComputedStyle(element).outlineStyle), 'solid');
          if (phase === 'running') { await page.keyboard.press('Tab'); assert(await page.locator('#restart-button').evaluate(element => element === document.activeElement)); }
          else { await page.keyboard.press('Tab'); assert(!await page.locator('#restart-button').evaluate(element => element === document.activeElement)); }
          await page.locator('#power-button').evaluate(element => element.blur());
        }
      }
      if (phase === 'running' || phase === 'stopped') await page.screenshot({ path: path.join(evidence, `${stage}-${phase}-${viewport.width}.png`), fullPage: true });
    } finally { await page.close(); }
  }
  if (stage === 'before') {
    for (const layout of layouts.filter(item => item.width < 720)) assert(layout.scrollWidth > layout.width, 'Expected original overflow was not reproduced');
  } else {
    for (const viewport of viewports) {
      const page = await browser.newPage({ locale: 'zh-CN', viewport }); events(page);
      try {
        await guard(page); await page.goto(current.origin); await settle(page);
        for (const view of ['overview', 'subscriptions', 'nodes', 'settings']) {
          await page.locator(`[data-view="${view}"]`).click(); await settle(page);
          const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
          assert(layout.scrollWidth <= layout.width, JSON.stringify({ view, ...layout }));
          if (view === 'overview') assertLayout(await measure(page));
          regressions.push({ view, ...layout });
          await page.screenshot({ path: path.join(evidence, `live-${view}-${viewport.width}.png`), fullPage: true });
        }
      } finally { await page.close(); }
    }
  }
  assert.deepEqual(pageErrors, []); assert.deepEqual(requestErrors, []); assert.deepEqual(postAttempts, []);
  const finalState = await fingerprints(await live());
  assert.deepEqual(finalState, session.baseline, 'Live process, user data or preferences changed');
  await writeJson(path.join(evidence, `${stage}.json`), { verifiedAt: new Date().toISOString(), origin: current.origin, phaseReplayUsesActualPage: true, liveViewsReadOnly: true,
    cssSha256: await hashFile(path.join(root, 'manager', 'public', 'style.css')), layouts, regressions, pageErrors, requestErrors, postAttempts,
    userDataBytesUnchanged: true, managerPidUnchanged: true, kernelPidAndStartedAtUnchanged: true, preferencesAndProxyUnchanged: true,
    desktopGeometryUnchanged: stage === 'after', keyboardAndDisabledStatesVerified: stage === 'after', baseline: finalState });
  console.log(`PASS ${stage}: 12 phase/viewport measurements, ${regressions.length} live-view checks, no live mutations.`);
} finally { await browser.close(); }
