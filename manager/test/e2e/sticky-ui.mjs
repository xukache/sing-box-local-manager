import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { makeServer } from '../../src/server.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

const { chromium } = await import(pathToFileURL(process.argv[2]).href);
const cleanup = [];
const { controller } = await subscriptionHarness({ after: fn => cleanup.push(fn) });
const getState = controller.state.bind(controller);
controller.state = async () => {
  const s = await getState();
  s.policy.enabled = true;
  return s;
};
const { server } = makeServer(controller);
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const browser = await chromium.launch({ channel:'msedge', headless:true });
const errors = [];
try {
  for (const [skin,mode] of [['classic','dark'],['paper','light']]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', e=>errors.push(e.message));
    page.on('console', e=>{ if(e.type()==='error') errors.push(e.text()); });
    await page.addInitScript(([s,m])=>{
      localStorage.setItem('sing-box-manager-skin',s);
      localStorage.setItem('sing-box-manager-theme',m);
    },[skin,mode]);
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.locator('[data-view="nodes"]').click();
    await page.locator('#create-group').click();
    await page.selectOption('#group-strategy','sticky');
    await page.locator('#sticky-help').waitFor();
    assert(await page.locator('#group-probe-fields').isHidden());
    for(const width of [1440,390,320]) {
      await page.setViewportSize({width,height:840});
      const check=await page.evaluate(async()=>{
        await document.fonts.ready;
        const root=document.documentElement, dialog=document.querySelector('#group-dialog');
        return [root.dataset.skin,root.dataset.theme,root.scrollWidth<=innerWidth,dialog.scrollWidth<=dialog.clientWidth,
          ['--text','--surface','--muted','--green'].every(k=>!!getComputedStyle(root).getPropertyValue(k))];
      });
      assert.deepEqual(check,[skin,mode,true,true,true]);
    }
    await page.selectOption('#group-strategy','urltest');
    assert(await page.locator('#sticky-help').isHidden());
    await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS sticky UI classic dark, paper light, 1440/390/320, no page or console errors');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  for (const fn of cleanup.reverse()) await fn();
}
