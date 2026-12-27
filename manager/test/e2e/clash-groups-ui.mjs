import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { makeServer } from '../../src/server.mjs';
import { rootDirectory } from '../../src/core/config.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

const { chromium } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const cleanups = [];
const { controller } = await subscriptionHarness({ after: fn => cleanups.push(fn) });
const fixture = JSON.parse(await readFile(new URL('../fixtures/subscriptions/advanced.json', import.meta.url), 'utf8'));
const idA = await controller.subscriptions.import({ type: 'file', filename: 'A.json', name: 'Advanced A', content: JSON.stringify(fixture) });
fixture.proxies[0].password = 'second-fixture';
const idB = await controller.subscriptions.import({ type: 'file', filename: 'B.json', name: 'Advanced B', content: JSON.stringify(fixture) });
await controller.activate(idA);
let generation = -1; let choices = {};
controller.clash = async (route, method = 'GET', body) => {
  if (generation !== controller.generation) { choices = {}; generation = controller.generation; }
  if (route === '/version') return { version: 'fixture' };
  if (route === '/configs') return { mode: 'rule' };
  const current = tag => choices[tag] ?? controller.config.source.outbounds.find(item => item.tag === tag)?.default ?? controller.config.source.outbounds.find(item => item.tag === tag)?.outbounds?.[0];
  if (route === '/proxies') return { proxies: Object.fromEntries(controller.config.source.outbounds.filter(item => item.outbounds).map(item => [item.tag, { now: current(item.tag) }])) };
  if (route.startsWith('/proxies/')) {
    const tag = decodeURIComponent(route.slice('/proxies/'.length));
    if (method === 'PUT') choices[tag] = body.name;
    return { now: current(tag) };
  }
  throw new Error('Unexpected fixture route');
};
const { server } = makeServer(controller);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const evidence = path.join(rootDirectory, 'docs', 'evidence', 'clash-compatibility');
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = []; const layouts = [];
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1365, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin); await page.locator('[data-view="nodes"]').click();
  const nested = page.getByRole('combobox', { name: '代理组 nested', exact: true });
  assert.equal(await nested.inputValue(), 'tls-ws');
  await nested.selectOption('grpc');
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('grpc'));
  assert.equal(controller.store.get(idA).groupSelections.nested, 'grpc');
  await page.locator('[data-view="overview"]').click(); await page.locator('#power-button').click();
  await page.waitForFunction(() => document.getElementById('current-node').textContent === 'grpc');
  await page.locator('[data-view="nodes"]').click();
  await page.getByRole('combobox', { name: '代理组 select', exact: true }).selectOption('auto');
  await page.waitForFunction(() => document.getElementById('current-node').textContent === 'hy2');
  await page.getByRole('combobox', { name: '代理组 select', exact: true }).selectOption('nested');
  await page.waitForFunction(() => document.getElementById('current-node').textContent === 'grpc');
  await page.locator('[data-view="subscriptions"]').click();
  const card = id => page.locator(`[data-subscription-id="${id}"]`);
  await card(idB).locator('[data-card-action="nodes"]').click();
  await page.locator('#nodes-view').waitFor({ state: 'visible' });
  for (const select of await page.locator('#node-groups select').all()) assert.equal(await select.isDisabled(), true);
  await page.locator('#activate-inspected').click();
  await page.waitForFunction(() => document.getElementById('current-node').textContent === 'tls-ws');
  await page.locator('[data-view="subscriptions"]').click();
  await card(idA).locator('[data-card-action="activate"]').click();
  await page.waitForFunction(() => document.getElementById('current-node').textContent === 'grpc');
  await page.locator('[data-view="nodes"]').click();
  assert.equal(await nested.inputValue(), 'grpc');
  await page.reload(); await page.locator('[data-view="nodes"]').click();
  assert.equal(await nested.inputValue(), 'grpc');
  for (const viewport of [{ width: 1365, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(async () => {
      await document.fonts.ready;
      const finite = document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime));
      await Promise.all(finite.map(animation => animation.finished.catch(() => {})));
    });
    const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, controls: [...document.querySelectorAll('#node-groups select')].map(node => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, width: rect.width }; }) }));
    assert(layout.scrollWidth <= layout.width, JSON.stringify(layout));
    assert(layout.controls.every(rect => rect.left >= 0 && rect.right <= layout.width && rect.width > 0));
    layouts.push(layout);
    await page.screenshot({ path: path.join(evidence, `groups-${viewport.width}.png`), fullPage: true });
  }
  assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, 'ui.json'), JSON.stringify({ verifiedAt: new Date().toISOString(), origin, backend: 'real', kernel: 'simulated', checks: ['stopped nested selection', 'startup restores group', 'urltest and nested current node', 'inactive group preview read-only', 'A-B-A choices', 'reload', 'desktop/mobile layouts'], layouts, pageErrors: errors }, null, 2) + '\n');
  console.log('PASS advanced groups UI: selection, read-only preview, A-B-A, reload, 1365/390/320px.');
} finally {
  await browser.close();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  for (const cleanup of cleanups.reverse()) await cleanup();
}
