import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeServer } from '../../src/server.mjs';
import { rootDirectory } from '../../src/core/config.mjs';
import { subscriptionHarness, sampleSource } from '../fixtures/subscription-harness.mjs';

const { chromium } = await import(pathToFileURL(path.resolve(process.argv[2])).href);
const cleanups = [];
const { controller } = await subscriptionHarness({ after: fn => cleanups.push(fn) }, {
  subscriptions: { download: async () => ({ content: JSON.stringify(sampleSource()), userinfo: `upload=${2 * 1024 ** 3};download=${8 * 1024 ** 3};total=${100 * 1024 ** 3}` }) },
});
const { server } = makeServer(controller);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const evidence = path.join(rootDirectory, 'docs', 'evidence', 'appearance');
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const checks = [];
const failures = [];
const warnings = [];
const interactions = [];
const assets = [];
const skins = ['paper', 'nord', 'solar', 'tokyo', 'catppuccin', 'rose', 'clay', 'classic', 'newyear'];
const modes = ['light', 'dark'];
const viewports = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }, { name: 'wide', width: 2000, height: 970 }];
const screenshots = new Set(['paper-light', 'nord-dark', 'catppuccin-light', 'clay-dark']);

async function settle(page) {
  await page.waitForFunction(() => window.managerTheme && document.getElementById('service-title').textContent !== '正在连接', null, { timeout: 15000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(finite.map(animation => animation.finished.catch(() => {})));
  });
}

async function metrics(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const styles = getComputedStyle(root);
    const radius = selector => {
      const element = document.querySelector(selector);
      return element ? Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0 : null;
    };
    const outside = [...document.querySelectorAll('main *, .sidebar *')].filter(element => {
      if (!element.offsetWidth || !element.offsetHeight) return false;
      const rect = element.getBoundingClientRect();
      return rect.left < -1 || rect.right > innerWidth + 1;
    }).slice(0, 5).map(element => `${element.tagName.toLowerCase()}.${element.className}`);
    const parse = value => {
      value = value.trim();
      if (value.startsWith('#')) {
        const hex = value.length === 4 ? [...value.slice(1)].map(char => char + char).join('') : value.slice(1, 7);
        return [0, 2, 4].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
      }
      const match = value.match(/[\d.]+/g);
      return match ? match.slice(0, 3).map(Number).map(part => part / 255) : [0, 0, 0];
    };
    const luminance = value => {
      const [r, g, b] = parse(value).map(part => part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (first, second) => {
      const a = luminance(styles.getPropertyValue(first));
      const b = luminance(styles.getPropertyValue(second));
      return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
    };
    return {
      skin: root.dataset.skin,
      mode: root.dataset.theme,
      appDisplay: getComputedStyle(document.querySelector('.app')).display,
      columns: getComputedStyle(document.querySelector('.app')).gridTemplateColumns,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      outside,
      segmentRadius: radius('.setup-band .segments'),
      indicatorRadius: radius('.setup-band .segment-indicator'),
      navRadius: radius('.nav-item'),
      buttonRadius: radius('.primary-button'),
      contrast: {
        muted: contrast('--muted', '--bg'),
        nav: contrast('--nav-text', '--sidebar'),
        ok: contrast('--ok', '--surface'),
      },
    };
  });
}

function verifyMetrics(result, expected) {
  assert.equal(result.skin, expected.skin);
  assert.equal(result.mode, expected.mode);
  assert.equal(result.appDisplay, 'grid');
  assert.equal(result.overflow, false, `horizontal overflow: ${JSON.stringify(result)}`);
  assert.deepEqual(result.outside, [], `elements outside viewport: ${result.outside.join(', ')}`);
  assert(result.segmentRadius <= 10, `segment radius ${result.segmentRadius}`);
  assert(result.indicatorRadius <= 8, `indicator radius ${result.indicatorRadius}`);
  assert(result.navRadius <= 10, `nav radius ${result.navRadius}`);
  assert(result.buttonRadius <= 10, `button radius ${result.buttonRadius}`);
  for (const [name, value] of Object.entries(result.contrast)) {
    assert(value >= 3, `${name} contrast ${value}`);
    if (value < 4.5) warnings.push({ scope: `${expected.skin}/${expected.mode}/${expected.viewport}`, name, value });
  }
}

async function dialogAndViews(page, viewport) {
  await page.locator('#appearance-quick').click();
  await page.locator('#appearance-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#skin-grid .skin-card').count(), skins.length);
  const footer = await page.locator('#close-appearance-done').boundingBox();
  assert(footer && footer.y + footer.height <= viewport.height + 1, `dialog footer outside viewport: ${JSON.stringify(footer)}`);
  const font = await page.locator('#font-input').boundingBox();
  assert(font && font.y + font.height <= viewport.height + 1, `font entry outside viewport: ${JSON.stringify(font)}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('appearance-dialog').open);
  for (const view of ['nodes', 'subscriptions', 'logs', 'settings']) {
    await page.locator(`[data-view="${view}"]`).click();
    await page.waitForFunction(id => {
      const section = document.getElementById(`${id}-view`);
      return !section.hidden && Number(getComputedStyle(section).opacity) === 1;
    }, view);
    const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    assert(layout.scrollWidth <= layout.width + 1, `${view} horizontal overflow: ${JSON.stringify(layout)}`);
  }
  await page.locator('[data-view="overview"]').click();
  await page.waitForFunction(() => Number(getComputedStyle(document.getElementById('overview-view')).opacity) === 1);
}

try {
  for (const asset of ['/', '/style.css', '/theme.js', '/i18n.js', '/errors.js', '/app.js', '/icons.js', '/subscriptions.js']) {
    const response = await fetch(origin + asset);
    assert.equal(response.status, 200, `${asset} returned ${response.status}`);
    assets.push({ asset, status: response.status });
  }

  const starter = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  await starter.goto(origin);
  await settle(starter);
  await starter.locator('#power-button').click();
  await starter.waitForFunction(() => document.getElementById('service-title').textContent === '代理运行中');
  await starter.close();
  interactions.push('fixture engine starts through the real UI without launching sing-box');

  for (const viewport of viewports) {
    for (const skin of skins) for (const mode of modes) {
      const key = `${skin}-${mode}-${viewport.name}`;
      const page = await browser.newPage({ locale: 'zh-CN', viewport });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
      try {
        await page.addInitScript(({ skin, mode }) => {
          localStorage.setItem('sing-box-manager-skin', skin);
          localStorage.setItem('sing-box-manager-theme', mode);
          localStorage.removeItem('sing-box-manager-font');
        }, { skin, mode });
        await page.goto(origin);
        await settle(page);
        const result = await metrics(page);
        verifyMetrics(result, { skin, mode, viewport: viewport.name });
        await dialogAndViews(page, viewport);
        assert.deepEqual(errors, [], `browser errors: ${errors.join(' | ')}`);
        checks.push({ key, ...result });
        if (screenshots.has(`${skin}-${mode}`)) await page.screenshot({ path: path.join(evidence, `${key}.png`) });
      } catch (error) {
        await page.screenshot({ path: path.join(evidence, `failure-${key}.png`) }).catch(() => {});
        failures.push({ key, error: error.message, errors });
      } finally {
        await page.close();
      }
    }
  }

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  await page.goto(origin);
  await settle(page);
  await page.locator('#appearance-quick').click();
  await page.locator('[data-skin-card="tokyo"]').click();
  await page.locator('[data-mode-pref="dark"]').click();
  await page.locator('#font-input').fill('KaiTi');
  await page.locator('#font-input').press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.documentElement.dataset.skin === 'tokyo' && document.documentElement.dataset.theme === 'dark');
  await page.reload();
  await settle(page);
  const persisted = await page.evaluate(() => ({ skin: document.documentElement.dataset.skin, mode: document.documentElement.dataset.theme, font: window.managerTheme.font, inlineFont: document.documentElement.style.getPropertyValue('--font-ui') }));
  assert.deepEqual(persisted, { skin: 'tokyo', mode: 'dark', font: 'KaiTi', inlineFont: '"KaiTi", var(--font-default)' });
  interactions.push('skin, dark mode and KaiTi survive a reload through the real appearance dialog');

  await page.locator('#appearance-quick').click();
  await page.mouse.click(2, 2);
  await page.waitForFunction(() => !document.getElementById('appearance-dialog').open);
  interactions.push('appearance dialog closes on backdrop click');

  await page.locator('#appearance-quick').click();
  await page.keyboard.press('Tab');
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    return { inside: document.getElementById('appearance-dialog').contains(active), outline: Number.parseFloat(getComputedStyle(active).outlineWidth) || 0 };
  });
  assert(focus.inside && focus.outline >= 1, `keyboard focus not visible: ${JSON.stringify(focus)}`);
  await page.keyboard.press('Escape');
  interactions.push('appearance dialog traps keyboard focus and shows a visible outline');

  const hoverBefore = await page.locator('#power-button').evaluate(element => getComputedStyle(element).backgroundColor);
  await page.locator('#power-button').hover();
  await page.waitForFunction(before => getComputedStyle(document.getElementById('power-button')).backgroundColor !== before, hoverBefore);
  interactions.push('primary action has a distinct hover background');

  await page.locator('[data-view="settings"]').click();
  const disabled = await page.locator('#save-bypass').evaluate(element => ({ disabled: element.disabled, opacity: Number(getComputedStyle(element).opacity) }));
  assert(disabled.disabled && disabled.opacity < 1, `disabled state not visible: ${JSON.stringify(disabled)}`);
  interactions.push('unchanged bypass form shows a visibly disabled save action');
  await page.locator('[data-view="overview"]').click();

  await page.evaluate(() => {
    localStorage.setItem('sing-box-manager-skin', 'swiss');
    localStorage.setItem('sing-box-manager-theme', 'dark');
    localStorage.removeItem('sing-box-manager-font');
  });
  await page.reload();
  await settle(page);
  const fallback = await page.evaluate(() => ({ skin: document.documentElement.dataset.skin, font: window.managerTheme.font }));
  assert.deepEqual(fallback, { skin: 'classic', font: '' });
  interactions.push('removed skin falls back to classic and clears custom font');
  await page.close();
} catch (error) {
  failures.push({ key: 'setup-or-interactions', error: error.message });
} finally {
  await browser.close();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  for (const cleanup of cleanups.reverse()) await cleanup();
}

const report = {
  checkedAt: new Date().toISOString(),
  realBackend: true,
  simulatedKernelAndProvider: true,
  assets,
  combinations: checks.length,
  checks,
  interactions,
  failures,
  warnings,
};
await writeFile(path.join(evidence, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
if (failures.length) {
  console.error(JSON.stringify({ failures, warnings }, null, 2));
  process.exitCode = 1;
} else {
  console.log(`PASS: ${assets.length} assets, ${checks.length} theme/mode/viewport combinations, ${interactions.length} interaction checks.`);
  console.log(`Contrast warnings below 4.5: ${warnings.length}`);
  console.log(`Evidence: ${evidence}`);
}
