// node manager/test/e2e/routing-ui.mjs <path to playwright/index.mjs>
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeServer } from '../../src/server.mjs';
import { createDefaultPolicy } from '../../src/routing/policy.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

const { chromium } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const cleanup = [];
const { controller } = await subscriptionHarness({ after: fn => cleanup.push(fn) });
const policy = createDefaultPolicy(['local-original']);
policy.rules = ['docs.example.org', 'status-' + 'a'.repeat(48) + '.example.net', 'services.example.org'].map((value, i) => ({
  id: 'sample-' + i, enabled: true, type: 'domain_suffix', value, target: 'direct', note: '',
}));
const { server } = makeServer(controller);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];

async function openRouting(page) {
  await page.goto(origin);
  await page.click('[data-view="routing"]');
  await page.waitForSelector('.rule-row');
  await page.evaluate(() => document.fonts.ready);
}

async function checkLayout(page, skin, theme) {
  const layout = await page.evaluate(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    const overlap = [...document.querySelectorAll('.rule-row')].some(row => {
      const badge = row.querySelector('.rule-type-badge').getBoundingClientRect();
      const value = row.querySelector('.rule-main').getBoundingClientRect();
      return value.top < badge.bottom && value.left < badge.right;
    });
    return [root.dataset.skin, root.dataset.theme, root.scrollWidth <= innerWidth, overlap,
      ['--surface', '--text', '--green-soft', '--green-strong'].every(k => !!style.getPropertyValue(k))];
  });
  assert.deepEqual(layout, [skin, theme, true, false, true]);
  assert.ok(await page.locator('#appearance-dialog').isHidden());
}

try {
  for (const [skin, theme, width] of [['classic','dark',1320], ['paper','light',390], ['newyear','dark',320]]) {
    await controller.updatePolicy(policy);
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width, height: 810 }, reducedMotion: width === 320 ? 'reduce' : 'no-preference' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(([skin, theme]) => {
      localStorage.setItem('sing-box-manager-skin', skin);
      localStorage.setItem('sing-box-manager-theme', theme);
    }, [skin, theme]);
    await openRouting(page);
    const rows = page.locator('.rule-row');
    const values = () => rows.locator('.rule-value').allTextContents();
    const askToRemove = async index => {
      const before = await values();
      await rows.nth(index).getByRole('button', { name: '删除规则' }).click();
      await page.waitForSelector('#delete-rule-dialog[open]');
      assert.deepEqual(await values(), before);
      assert.equal(await page.innerText('#delete-rule-value'), before[index]);
      assert.ok(await page.isVisible('#cancel-delete-rule:focus'));
      assert.ok(await page.locator('#delete-rule-dialog').evaluate(dialog => {
        const rect = dialog.getBoundingClientRect();
        return dialog.scrollWidth <= dialog.clientWidth && rect.left >= 0 && rect.right <= innerWidth;
      }));
    };
    const confirmRemoval = async () => {
      await page.click('#confirm-delete-rule');
      await page.waitForSelector('#delete-rule-dialog', { state: 'hidden' });
    };
    const remove = async index => { await askToRemove(index); await confirmRemoval(); };
    const original = policy.rules.map(rule => rule.value);
    const waitForPoll = () => page.waitForResponse(r => r.url() === origin + '/api/state');
    await checkLayout(page, skin, theme);
    // Unchanged polls previously detached all handlers from the current draft.
    await waitForPoll();
    await page.fill('#route-test-input', original[1]);
    await page.click('#route-test-submit');
    await page.waitForSelector('#route-test-result');
    for (const dismissal of ['#cancel-delete-rule', '#close-delete-rule', 'Escape']) {
      await askToRemove(1);
      if (dismissal === 'Escape') await page.keyboard.press('Escape');
      else await page.click(dismissal);
      await page.waitForSelector('#delete-rule-dialog', { state: 'hidden' });
      await rows.nth(1).locator('button[aria-label="删除规则"]:focus').waitFor();
      assert.deepEqual(await values(), original);
      assert.ok(await page.isDisabled('#save-routing'));
      assert.ok(await page.isVisible('#route-test-result'));
    }
    await askToRemove(1);
    await waitForPoll();
    assert.deepEqual(await values(), original);
    await confirmRemoval();
    assert.deepEqual(await values(), [original[0], original[2]]);
    assert.ok(await page.locator('#route-test-result').isHidden());
    assert.ok(await page.isHidden('#notice'));
    assert.equal(await page.locator('#undo-rule, #rule-status').count(), 0);
    assert.ok(await page.isEnabled('#save-routing'));
    assert.equal(controller.policy.rules.length, 3);
    await checkLayout(page, skin, theme);
    await waitForPoll();
    await page.click('#discard-routing');
    assert.deepEqual(await values(), original);
    assert.ok(await page.isDisabled('#save-routing'));

    await rows.first().locator('input').click();
    assert.equal(await rows.first().locator('input').isChecked(), false);
    await askToRemove(1);
    await page.click('#cancel-delete-rule');
    await page.waitForSelector('#delete-rule-dialog', { state: 'hidden' });
    assert.deepEqual(await values(), original);
    assert.equal(await rows.first().locator('input').isChecked(), false);
    await page.click('#discard-routing');
    assert.ok(await rows.first().locator('input').isChecked());
    await rows.first().getByRole('button', { name: '下移优先级' }).click();
    assert.deepEqual(await values(), [original[1], original[0], original[2]]);
    await rows.first().locator('select').selectOption('reject');
    await page.locator('#preset-grid input').first().click();
    assert.equal(await page.locator('#preset-grid input').first().isChecked(), false);
    await page.click('#discard-routing');

    const edit = rows.first().getByRole('button', { name: '编辑规则' });
    await edit.click();
    await page.fill('#rule-note', '演示');
    await page.click('#submit-rule-dialog');
    await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === '编辑规则');
    assert.equal(await rows.first().locator('.rule-note').innerText(), '演示');
    await remove(1);
    if (skin === 'classic') {
      // A different view can commit settings while the router still has an unsaved draft.
      await controller.updatePolicy({ ...controller.policy, notifications: { desktop: false } });
      await page.waitForFunction(() => !document.querySelector('#notify-toggle').checked);
    }
    await page.click('#save-rules');
    await page.waitForFunction(() => document.querySelector('#save-routing').disabled && !document.querySelector('#add-rule').disabled);
    if (skin === 'classic') assert.equal(controller.policy.notifications.desktop, false);
    await openRouting(page);
    assert.deepEqual(await values(), [original[0], original[2]]);
    assert.equal(await rows.first().locator('.rule-note').innerText(), '演示');
    await remove(1);
    await remove(0);
    assert.ok(await page.isVisible('#no-custom-rules'));
    await page.click('#save-routing');
    await page.waitForFunction(() => document.querySelector('#save-routing').disabled && !document.querySelector('#add-rule').disabled);
    assert.deepEqual(controller.policy.rules, []);
    await page.close();
    console.log('PASS', skin, theme, width, 'poll, confirm, cancel, close, Escape, focus, draft, order, save, reload, empty list');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  for (const fn of cleanup.reverse()) await fn();
}
