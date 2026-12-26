import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { rootDirectory, readJson, writeJson } from '../../src/core/config.mjs';
import { launch } from '../../src/cli/launch.mjs';
import { sampleSource } from '../fixtures/subscription-harness.mjs';

async function ports() {
  const servers = [];
  try {
    for (let i = 0; i < 2; i++) {
      const server = net.createServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      servers.push(server);
    }
    return servers.map(server => server.address().port);
  } finally {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
  }
}

// Two real manager processes and real kernels, isolated runtime, fake Windows settings.
test('launcher hands the proxy across an upgrade; only final exit resets it', {timeout:60000}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sb-handoff-live-'));
  const manager = path.join(root, 'manager');
  const serverPath = path.join(root, 'isolated.mjs');
  const instance = path.join(manager, 'runtime', 'instance.json');
  const calls = async () => (await readFile(path.join(root,'proxy-actions'),'utf8')).trim().split('\n');
  async function request(info, route, body) {
    const origin = 'http://127.0.0.1:' + info.port;
    const token = (await (await fetch(origin)).text()).match(/name="manager-token" content="([^"]+)"/)[1];
    const response = await fetch(origin + '/api/' + route, {
      method:body ? 'POST' : 'GET', headers:{'X-Manager-Token': token}, body:body && JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function boot(restart) {
    const info = await launch({root, serverPath, restart, noOpen:true});
    for (let i=0; i<100; i++) {
      const state = await request(info, 'state');
      if (state.phase === 'running') return info;
      assert.notEqual(state.phase, 'error',state.lastError);
      await delay(100);
    }
    assert.fail('isolated kernel did not become ready');
  }
  try {
    await mkdir(manager);
    const [port, control] = await ports();
    const source = sampleSource();
    source.inbounds[0].listen_port = port;
    source.experimental.clash_api.external_controller = '127.0.0.1:' + control;
    source.experimental.cache_file.enabled = false;
    await writeJson(path.join(root,'config.json'),source);
    await copyFile(path.join(rootDirectory,'sing-box.exe'),path.join(root,'sing-box.exe'));
    await writeJson(path.join(manager,'preferences.json'),{ autoStart:true,systemProxy:true,mode:'rule' });
    const moduleUrl = name => JSON.stringify(new URL('../../src/' + name, import.meta.url).href);
    await writeFile(serverPath,`
      import { appendFile } from 'node:fs/promises';
      import { startManager } from ${moduleUrl('server.mjs')};
      import { Controller } from ${moduleUrl('core/controller.mjs')};
      const root = process.cwd();
      const restartId = process.argv.find(x => x.startsWith('--proxy-restart='))?.split('=')[1];
      const record = op => appendFile('proxy-actions',op+'\\n');
      const proxy = {
        status: async()=>({available:true,owned:true,enabled:true}),
        ownsPort: async p => p === ${port},
        restore: async()=>{await record('restore'); return {restored:true};},
        enable: async()=>record('enable'),
      };
      const startup = {status:async()=>({enabled:true,available:true})};
      const controller = await new Controller({root,proxy,startup}).init(restartId);
      await startManager({root,port:0,controller,restartId});
    `);
    const initial = await boot(false);
    const baseline = await calls();
    assert.equal(baseline.at(-1),'enable');
    await request(initial,'restart',{});
    assert.deepEqual(await calls(),baseline);
    const next = await boot(true);
    assert.notEqual(initial.pid,next.pid);
    assert.deepEqual(await calls(),baseline);
    await request(next,'exit',{});
    assert.deepEqual(await calls(),[...baseline,'restore']);
  } finally {
    const info = await readJson(instance,null);
    if (info) await request(info,'exit',{}).catch(()=>{});
    for (let i=0; i<50 && await readJson(instance,null); i++) await delay(100);
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
