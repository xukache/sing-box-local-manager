import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFile, mkdir, open, rm, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Controller } from './core/controller.mjs';
import { rootDirectory, readJson, writeJson } from './core/config.mjs';
import { WindowsTray } from './platform/tray.mjs';
import { closeWinHelperClient } from './platform/win-native.mjs';

const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['styles/style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['scripts/app.js', 'text/javascript; charset=utf-8']],
  ['/icons.js', ['scripts/icons.js', 'text/javascript; charset=utf-8']],
  ['/subscriptions.js', ['scripts/subscriptions.js', 'text/javascript; charset=utf-8']],
  ['/theme.js', ['scripts/theme.js', 'text/javascript; charset=utf-8']],
  ['/routing.js', ['scripts/routing.js', 'text/javascript; charset=utf-8']],
  ['/groups.js', ['scripts/groups.js', 'text/javascript; charset=utf-8']],
]);

async function bodyOf(request, limit = 8192) {
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求内容过大。'), { status: 413 });
    chunks.push(chunk);
  }
  const content = Buffer.concat(chunks).toString('utf8');
  try { return content ? JSON.parse(content) : {}; }
  catch { throw Object.assign(new Error('无效的 JSON 请求。'), { status: 400 }); }
}

export function makeServer(controller, options = {}) {
  const token = options.token ?? randomBytes(32).toString('hex');
  const instanceId = options.instanceId ?? randomBytes(16).toString('hex');
  let closing = false;
  const server = http.createServer(async (request, response) => {
    const host = `127.0.0.1:${server.address().port}`;
    const origin = `http://${host}`;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };
    try {
      if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin)) return send(403, { error: '请求来源不允许。' });
      const url = new URL(request.url, origin);
      if (url.pathname === '/api/health' && request.method === 'GET') return send(200, { app: 'sing-box-local-manager', instanceId });
      if (files.has(url.pathname) && request.method === 'GET') {
        const [name, contentType] = files.get(url.pathname);
        let content = await readFile(path.join(publicDirectory, name));
        if (name === 'index.html') content = content.toString('utf8').replace('__MANAGER_TOKEN__', token);
        response.writeHead(200, { 'Content-Type': contentType }); response.end(content); return;
      }
      if (!url.pathname.startsWith('/api/')) return send(404, { error: '页面不存在。' });
      if (request.headers['x-manager-token'] !== token) return send(403, { error: '会话已失效，请刷新管理页。' });
      if (closing) return send(503, { error: '管理器正在退出。' });
      if (request.method === 'GET' && url.pathname === '/api/state') return send(200, await controller.state());
      if (request.method === 'GET' && url.pathname === '/api/subscriptions') return send(200, { items: controller.subscriptions.list() });
      if (request.method === 'GET' && url.pathname === '/api/subscriptions/nodes') return send(200, await controller.subscriptions.nodes(url.searchParams.get('id')));
      if (request.method === 'GET' && url.pathname === '/api/logs') {
        const after = Number(url.searchParams.get('after') ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) return send(400, { error: '日志位置无效。' });
        return send(200, { entries: controller.logs.filter(entry => entry.id > after), latest: controller.logId });
      }
      if (request.method !== 'POST') return send(405, { error: '请求方法不允许。' });
      const limit = url.pathname === '/api/subscriptions/import' ? 6 * 1024 * 1024 : (url.pathname.startsWith('/api/policy') ? 512 * 1024 : 8192);
      const body = await bodyOf(request, limit);
      const notifyMutate = () => { try { options.onMutate?.(); } catch {} };
      switch (url.pathname) {
        case '/api/subscriptions/import':
          if (body.activate !== undefined && typeof body.activate !== 'boolean') return send(400, { error: '导入后切换选项无效。' });
          return send(202, { operationId: controller.importSubscription(body) });
        case '/api/subscriptions/refresh':
          controller.store.get(body.id);
          return send(202, { operationId: controller.beginJob('refresh', async () => { await controller.subscriptions.refresh(body.id); await controller.onSubscriptionRefreshed(body.id); return { id: body.id }; }) });
        case '/api/subscriptions/update':
          controller.assertNotSwitching(); controller.store.get(body.id);
          return send(202, { operationId: controller.updateSubscription(body.id) });
        case '/api/subscriptions/activate':
          controller.assertNotSwitching(); controller.store.get(body.id);
          return send(202, { operationId: controller.beginJob('activate', async () => { await controller.activate(body.id); return { id: body.id }; }) });
        case '/api/subscriptions/toggle':
          if (typeof body.enabled !== 'boolean') return send(400, { error: '开关值无效。' });
          await controller.setSubscriptionEnabled(body.id, body.enabled); break;
        case '/api/subscriptions/rename': await controller.subscriptions.rename(body.id, body.name); break;
        case '/api/subscriptions/remove': {
          if (controller.policy?.enabled && controller.policy.enabledSubscriptionIds.includes(body.id)) {
            return send(409, { error: '该订阅当前正参与节点池，请先关闭参与开关后再删除。' });
          }
          return send(200, { ok: true, undoToken: await controller.subscriptions.remove(body.id) });
        }
        case '/api/subscriptions/undo': await controller.subscriptions.undo(body.token); break;
        case '/api/policy': await controller.updatePolicy(body.policy); break;
        case '/api/policy/test': return send(200, controller.testRoute(body.input, body.policy));
        case '/api/groups/select': await controller.selectGroupMember(body.groupId, body.member); break;
        case '/api/groups/check': return send(200, { ok: true, results: await controller.checkGroups(body.groupId ?? null) });
        case '/api/groups/speedtest': controller.startBandwidthTest({ groupId: body.groupId ?? null, nodeTag: body.nodeTag ?? null }); break;
        case '/api/notify/test': return send(200, await controller.testNotification());
        case '/api/start': await controller.start(); break;
        case '/api/stop': await controller.stop(); break;
        case '/api/restart': await controller.restart(); break;
        case '/api/proxy':
          if (typeof body.enabled !== 'boolean') return send(400, { error: '开关值无效。' });
          await controller.setProxy(body.enabled); break;
        case '/api/restore-proxy': await controller.restoreProxy(); break;
        case '/api/startup':
          if (typeof body.enabled !== 'boolean') return send(400, { error: '开关值无效。' });
          await controller.setStartup(body.enabled); break;
        case '/api/bypass': await controller.setBypass(body.domains); break;
        case '/api/mode': await controller.setMode(body.mode); break;
        case '/api/select': await controller.select(body.name, body.group); break;
        case '/api/test': controller.startMeasurement(body.name); break;
        case '/api/exit':
          if (controller.operations.some(item => item.status === 'running')) return send(409, { error: '订阅操作正在进行，请完成后退出。' });
          closing = true;
          try { await controller.stop(); }
          catch (error) { closing = false; throw error; }
          finally { await controller.flushLogs(); }
          send(200, { ok: true });
          setTimeout(() => { server.close(); server.closeAllConnections(); }, 150).unref(); return;
        default: return send(404, { error: '接口不存在。' });
      }
      notifyMutate();
      send(200, { ok: true });
    } catch (error) { send(error.status ?? 400, { error: controller.redact(error.message) }); }
  });
  server.requestTimeout = 120000;
  server.headersTimeout = 10000;
  return { server, token, instanceId };
}

export async function startManager(options = {}) {
  const root = options.root ?? rootDirectory;
  const runtimeDirectory = path.join(root, 'manager', 'runtime');
  await mkdir(runtimeDirectory, { recursive: true });
  const lockPath = path.join(runtimeDirectory, 'manager.lock');
  let lock;
  try { lock = await open(lockPath, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = await readJson(lockPath, {}).catch(() => ({}));
    if ((!Number.isInteger(owner.pid) || owner.pid < 1) && Date.now() - (await stat(lockPath)).mtimeMs < 30000) {
      throw new Error('管理器正在创建启动记录，请稍后重试。');
    }
    let live = false;
    if (Number.isInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); live = true; } catch (probe) { if (probe.code !== 'ESRCH') live = true; }
    }
    if (live) throw new Error('管理器已在运行，或正在启动。');
    await rm(lockPath, { force: true });
    lock = await open(lockPath, 'wx');
  }
  await lock.writeFile(JSON.stringify({ pid: process.pid }));
  let controller;
  try {
    controller = options.controller ?? await new Controller({ root }).init();
    let tray = null;
    const { server, token, instanceId } = makeServer(controller, { onMutate: () => tray?.refresh() });
    const firstPort = options.port ?? 18080;
    for (let port = firstPort; port < firstPort + 20; port++) {
      try {
        await new Promise((resolve, reject) => {
          const onError = error => { server.off('listening', onListening); reject(error); };
          const onListening = () => { server.off('error', onError); resolve(); };
          server.once('error', onError); server.once('listening', onListening); server.listen(port, '127.0.0.1');
        });
        break;
      } catch (error) { if (error.code !== 'EADDRINUSE' || port === firstPort + 19) throw error; }
    }
    const port = server.address().port;
    const instancePath = path.join(runtimeDirectory, 'instance.json');
    await writeJson(instancePath, { pid: process.pid, port, instanceId });
    if (options.tray === true && process.platform === 'win32' && process.env.SINGBOX_MANAGER_NO_TRAY !== '1') {
      tray = new WindowsTray(runtimeDirectory, { onLog: (level, text) => controller.log(level, text) });
      controller.notifier?.setTraySender?.((title, message) => tray.notify(title, message));
      void tray.start({ port, token, parentPid: process.pid });
    }
    server.once('close', () => {
      void (async () => {
        controller.notifier?.setTraySender?.(null);
        await tray?.stop().catch(() => {});
        await closeWinHelperClient(runtimeDirectory).catch(() => {});
        await rm(instancePath, { force: true });
        await lock.close();
        await rm(lockPath, { force: true });
      })().catch(error => console.error(`管理器记录清理失败：${error.message}`));
    });
    let exiting = false;
    const shutdown = async () => {
      if (exiting) return; exiting = true;
      try { await controller.stop(); }
      catch (error) { console.error(error.message); }
      finally { await controller.flushLogs(); }
      server.close(); server.closeAllConnections();
    };
    process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
    console.log(`sing-box manager: http://127.0.0.1:${port}`);
    if (controller.preferences.autoStart) {
      void controller.start().then(() => tray?.refresh()).catch(error => controller.log('ERROR', `自动启动失败：${error.message}`));
    }
    return { server, controller, port, tray };
  } catch (error) { await closeWinHelperClient(runtimeDirectory).catch(() => {}); await lock.close(); await rm(lockPath, { force: true }); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startManager({ tray: true }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
