// node manager/test/e2e/language-ui.mjs <path to playwright/index.mjs>
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rootDirectory } from '../../src/core/config.mjs';
import { createDefaultPolicy } from '../../src/routing/policy.mjs';
import { makeServer } from '../../src/server.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

const { chromium } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const output = path.join(rootDirectory, 'docs', 'evidence', 'language');
await mkdir(output, { recursive: true });
const cleanup = [];
const { controller, calls } = await subscriptionHarness({ after: fn => cleanup.push(fn) });
const policy = createDefaultPolicy(['local-original']);
await controller.updatePolicy(policy);
const { server } = makeServer(controller);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];

async function checkFonts(page, family) {
  const result = await page.evaluate(async () => {
    await document.fonts.ready;
    const style = selector => getComputedStyle(document.querySelector(selector));
    const first = selector => style(selector).fontFamily.split(',')[0].replaceAll('"', '');
    return {
      body: first('body'),
      heading: first('#page-title'),
      action: first('#power-button'),
      weights: ['body', '#power-button', '#page-title'].map(selector => style(selector).fontWeight),
      mono: first('#http-address'),
      loaded: [...document.fonts].some(face => face.family === 'Inter' && face.status === 'loaded'),
    };
  });
  assert.equal(result.body, family);
  assert.equal(result.action, family);
  assert.equal(result.mono, 'Cascadia Mono');
  if (family !== 'LXGW WenKai') assert.equal(result.heading, family);
  if (family === 'Inter') {
    assert.deepEqual(result.weights, ['400', '500', '600']);
    assert.equal(result.loaded, true);
  }
}

async function checkLayout(page, view) {
  const issues = await page.evaluate(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    const problems = ['--text', '--surface', '--green-strong', '--control-radius'].filter(key => !style.getPropertyValue(key));
    if (root.scrollWidth > innerWidth) problems.push('page overflow');
    for (const el of document.querySelectorAll('dialog[open], .view.active, .page-heading, .sidebar')) {
      if (el.scrollWidth > el.clientWidth + 1) problems.push(el.id || el.className);
    }
    return problems;
  });
  assert.deepEqual(issues, [], view + ' at ' + page.viewportSize().width);
}

try {
  for (const [locale, skin, theme, width] of [
    ['en-US', 'classic', 'dark', 1440],
    ['zh-CN', 'paper', 'light', 390],
    ['en-GB', 'newyear', 'dark', 320],
  ]) {
    const page = await browser.newPage({ locale, viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const writes = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      errors.push('External request: ' + url.origin);
      return route.abort();
    });
    page.on('request', request => { if (request.method() === 'POST') writes.push(new URL(request.url()).pathname); });
    await page.addInitScript(([skin, theme]) => {
      localStorage.setItem('sing-box-manager-skin', skin);
      localStorage.setItem('sing-box-manager-theme', theme);
    }, [skin, theme]);
    await page.goto(origin);
    const toggle = page.locator('#language-toggle');
    const language = () => page.locator('html').getAttribute('lang');
    const text = selector => page.locator(selector).textContent();
    const go = view => page.click('[data-view="' + view + '"]');
    await page.waitForSelector('#overview-node-list .node-row');
    assert.equal(await language(), locale === 'zh-CN' ? 'zh-CN' : 'en');
    if (locale === 'zh-CN') await toggle.click();
    assert.equal(await toggle.innerText(), '中文');
    assert.equal(await text('#overview-subscription-name'), 'Default profile');
    await checkFonts(page, 'Inter');
    assert(await page.evaluate(() => performance.getEntriesByName(location.origin + '/assets/fonts/InterVariable.woff2').length > 0));
    await page.screenshot({ path: path.join(output, 'en-' + skin + '-' + width + '.png') });
    const untranslated = await page.evaluate(() => {
      const labels = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.parentElement.closest('.brand, #language-toggle, #log-entries')) labels.push(node.data);
      }
      for (const el of document.querySelectorAll('body [title], body [aria-label], body [placeholder]')) {
        if (el.closest('#language-toggle, #log-entries')) continue;
        for (const attr of ['title', 'aria-label', 'placeholder']) labels.push(el.getAttribute(attr));
      }
      return labels.filter(label => /\p{Script=Han}/u.test(label));
    });
    assert.deepEqual(untranslated, []);
    const labels = { overview: 'Overview', routing: 'Routing', nodes: 'Nodes', subscriptions: 'Subscriptions', logs: 'Logs', settings: 'Settings' };
    for (const [view, title] of Object.entries(labels)) {
      await go(view);
      assert.equal(await text('#page-title'), title);
      await checkLayout(page, view);
      const trigger = { nodes: 'create-group', routing: 'add-rule', subscriptions: 'open-import', settings: 'open-appearance' }[view];
      if (trigger) {
        await page.click('#' + trigger);
        await page.waitForSelector('dialog[open]');
        await checkLayout(page, trigger);
        assert.doesNotMatch(await page.locator('dialog[open]').innerText(), /\p{Script=Han}/u);
        await page.keyboard.press('Escape');
      }
    }
    await page.fill('#bypass-domains', 'draft.example.com');
    await go('nodes');
    await page.fill('#node-search', '节点');
    await go('routing');
    await page.click('[data-default-policy="proxy"]');
    await page.fill('#route-test-input', 'example.org');
    await toggle.focus();
    await page.keyboard.press('Enter');
    assert.equal(await text('#page-title'), '路由');
    await checkFonts(page, 'LXGW WenKai');
    assert.equal(await toggle.innerText(), 'English');
    assert.equal(await text('#routing-dirty-status'), '有未保存修改');
    assert.equal(await page.inputValue('#route-test-input'), 'example.org');
    assert.equal(await page.inputValue('#node-search'), '节点');
    assert.equal(await page.inputValue('#bypass-domains'), 'draft.example.com');
    assert.equal(await text('#bypass-status'), '未保存');
    await toggle.click();
    await checkFonts(page, 'Inter');
    assert.equal(await text('#routing-dirty-status'), 'Unsaved changes');
    assert.equal(await text('#bypass-status'), 'Unsaved');
    assert.equal(await page.locator('[data-default-policy="proxy"]').getAttribute('aria-pressed'), 'true');
    await page.click('#discard-routing');
    await go('settings');
    await page.click('#discard-bypass');
    if (locale !== 'zh-CN') await toggle.click();
    await page.reload();
    await page.waitForSelector('#overview-node-list .node-row');
    assert.equal(await language(), locale === 'zh-CN' ? 'en' : 'zh-CN');
    await checkFonts(page, locale === 'zh-CN' ? 'Inter' : 'LXGW WenKai');
    if (width === 1440) {
      await page.click('#appearance-quick');
      await page.fill('#font-input', 'Arial');
      await page.press('#font-input', 'Enter');
      await page.click('#close-appearance-done');
      await checkFonts(page, 'Arial');
      await toggle.click();
      await checkFonts(page, 'Arial');
      await page.click('#appearance-quick');
      await page.click('#font-reset');
      await page.click('#close-appearance-done');
      await checkFonts(page, 'Inter');
    }
    assert.deepEqual(writes, []);
    await page.close();
  }
  assert.equal(calls.spawned, 0);
  const page = await browser.newPage({ locale: 'en-US' });
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
    get() { throw new DOMException('Storage disabled', 'SecurityError'); },
  }));
  await page.goto(origin);
  await page.click('#power-button:enabled');
  await page.getByText('Proxy running', { exact: true }).first().waitFor();
  const started = calls.spawned;
  await page.click('#language-toggle');
  assert.equal(await page.textContent('#service-title'), '代理运行中');
  assert.equal(calls.spawned, started);
  assert.equal(calls.killed, 0);
  await page.close();
  assert.deepEqual(errors, []);
  console.log('Language switching, local preference, drafts and layout passed.');
} finally {
  await browser.close();
  server.close();
  for (const fn of cleanup) await fn();
}
