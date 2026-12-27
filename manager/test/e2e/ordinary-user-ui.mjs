import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { rootDirectory, readJson, writeJson } from '../../src/core/config.mjs';

const { chromium } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const instance = await readJson(path.join(rootDirectory, 'manager', 'runtime', 'instance.json'));
const origin = `http://127.0.0.1:${instance.port}`;
const evidence = path.join(rootDirectory, 'docs', 'evidence');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
try {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1365, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.locator('[data-view="settings"]').click();
  await page.waitForFunction(() => !document.getElementById('bypass-domains').disabled);
  assert.equal(await page.locator('#startup-toggle').isChecked(), true);
  const editor = page.locator('#bypass-domains');
  const original = await editor.inputValue();
  await editor.fill('https://invalid.example.com');
  await page.waitForTimeout(2100);
  assert.equal(await editor.inputValue(), 'https://invalid.example.com');
  await page.locator('#save-bypass').click();
  await page.waitForFunction(() => !document.getElementById('error').hidden);
  assert.equal(await editor.inputValue(), 'https://invalid.example.com');
  assert.equal(await page.locator('#bypass-status').textContent(), '未保存');
  await page.locator('#discard-bypass').click();
  assert.equal(await editor.inputValue(), original);
  await page.locator('#dismiss-error').click();
  try {
    await editor.fill(original + '\nui.example.invalid');
    await page.locator('#save-bypass').click();
    await page.waitForFunction(() => document.getElementById('bypass-status').textContent.startsWith('已应用') && document.getElementById('save-bypass').disabled);
    await page.reload();
    await page.locator('[data-view="settings"]').click();
    await page.waitForFunction(() => document.getElementById('bypass-domains').value.includes('ui.example.invalid'));
    await editor.fill('');
    await page.locator('#save-bypass').click();
    await page.waitForFunction(() => document.getElementById('bypass-status').textContent === '已应用 · 0 项');
  } finally {
    await editor.fill(original);
    await page.locator('#save-bypass').click();
    await page.waitForFunction(() => document.getElementById('bypass-status').textContent.startsWith('已应用') && document.getElementById('save-bypass').disabled);
  }
  await page.screenshot({ path: path.join(evidence, 'settings-desktop.png'), fullPage: true });
  const layouts = [];
  for (const viewport of [{ width: 1365, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => ({
      width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
      overlaps: [...document.querySelectorAll('#settings-view button, #settings-view textarea, #startup-toggle')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.left < 0 || r.right > window.innerWidth + 1;
      }).map(el => el.id),
    }));
    assert(layout.scrollWidth <= layout.width, JSON.stringify(layout));
    assert.deepEqual(layout.overlaps, []);
    layouts.push(layout);
    if (viewport.width === 390) await page.screenshot({ path: path.join(evidence, 'settings-mobile.png'), fullPage: true });
  }
  assert.deepEqual(errors, []);
  // No explicit browser proxy: Edge reads the current user's Windows proxy.
  const web = await context.newPage();
  const response = await web.goto('https://github.com/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  assert.equal(response.status(), 200);
  const githubTitle = await web.title();
  await writeJson(path.join(evidence, 'ordinary-user-ui.json'), {
    verifiedAt: new Date().toISOString(), browser: 'Microsoft Edge, default system proxy', origin,
    invalidInputRetained: true, pollingRetainedEdits: true, discard: true,
    saveAndReload: true, clear: true, companyDomainsRestored: true,
    layouts, pageErrors: errors, githubStatus: response.status(), githubTitle,
  });
  console.log('PASS: actual Edge form edit, invalid input, polling, discard, save/reload and empty list');
  console.log('PASS: desktop, 390px and 320px layouts, no horizontal overflow or page errors');
  console.log(`PASS: Edge with default system proxy opened GitHub (${response.status()})`);
} finally {
  await browser.close();
}
