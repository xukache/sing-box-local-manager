import { spawn } from 'node:child_process';
import { open, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rootDirectory, readJson } from '../core/config.mjs';
import { executeFile } from '../core/processes.mjs';
import { recoverRestart, RESTART_LIMIT_MS } from '../platform/proxy-restart.mjs';
import { WindowsProxy } from '../platform/proxy.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

async function findInstance(runtime) {
  try {
    const info = await readJson(path.join(runtime, 'instance.json'), null);
    if (!info || !Number.isInteger(info.port) || info.port < 1 || info.port > 65535) return null;
    const response = await fetch(`http://127.0.0.1:${info.port}/api/health`, { signal: AbortSignal.timeout(1000) });
    const result = await response.json();
    return result.app === 'sing-box-local-manager' && result.instanceId === info.instanceId ? info : null;
  } catch { return null; }
}

async function requestGracefulExit(instance) {
  const origin = `http://127.0.0.1:${instance.port}`;
  const page = await fetch(`${origin}/`, { signal: AbortSignal.timeout(2000) });
  if (!page.ok) throw new Error(`管理页响应异常（HTTP ${page.status}）`);
  const html = await page.text();
  const match = /<meta\s+name="manager-token"\s+content="([^"]+)"/i.exec(html);
  if (!match) throw new Error('未能读取运行中管理器的会话令牌。');
  const exitResponse = await fetch(`${origin}/api/exit`, {
    method: 'POST',
    headers: { 'X-Manager-Token': match[1], 'Content-Type': 'application/json' },
    body: JSON.stringify({ restart: true }),
    signal: AbortSignal.timeout(12000),
  });
  if (exitResponse.status === 409) {
    const data = await exitResponse.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || '当前有订阅操作正在进行，请稍后重试重启。'), { abortRestart: true });
  }
  if (!exitResponse.ok) {
    const data = await exitResponse.json().catch(() => ({}));
    throw new Error(data.error || `退出请求失败（HTTP ${exitResponse.status}）`);
  }
  return (await exitResponse.json()).restartId;
}

async function waitForShutdown(runtime, pid, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  const lockPath = path.join(runtime, 'manager.lock');
  while (Date.now() < deadline) {
    const stillAlive = isAlive(pid);
    const lockOwner = await readJson(lockPath, null).catch(() => null);
    if (!stillAlive && !lockOwner) return true;
    await pause(150);
  }
  return !isAlive(pid);
}

async function forceStopAndRecover(runtime, pid) {
  if (isAlive(pid)) {
    if (process.platform === 'win32') {
      await executeFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }).catch(() => {});
    } else {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
    for (let i = 0; i < 20 && isAlive(pid); i++) await pause(150);
  }
  if (process.platform === 'win32') {
    await new WindowsProxy(runtime).restore().catch(() => {});
  }
  await rm(path.join(runtime, 'instance.json'), { force: true }).catch(() => {});
  await rm(path.join(runtime, 'manager.lock'), { force: true }).catch(() => {});
}

async function stopExisting(runtime) {
  const instance = await findInstance(runtime);
  if (instance) {
    console.log(`检测到管理器正在运行（PID ${instance.pid}），正在平滑关闭…`);
    let exited = false;
    let restartId;
    try {
      restartId = await requestGracefulExit(instance);
      exited = await waitForShutdown(runtime, instance.pid, 12000);
    } catch (error) {
      if (error.abortRestart) throw error;
      console.warn(`平滑退出未完成（${error.message}），尝试强制清理旧进程…`);
    }
    if (!exited) {
      if (restartId) await recoverRestart(runtime, restartId, new WindowsProxy(runtime));
      await forceStopAndRecover(runtime, instance.pid);
      return;
    }
    return restartId;
  }
  const owner = await readJson(path.join(runtime, 'manager.lock'), null).catch(() => null);
  if (isAlive(owner?.pid)) {
    console.log(`检测到未就绪或残留的管理器进程（PID ${owner.pid}），正在关闭…`);
    await forceStopAndRecover(runtime, owner.pid);
  }
}

export async function launch(options = {}) {
  const root = options.root ?? rootDirectory;
  const argv = options.argv ?? process.argv.slice(2);
  const restart = options.restart ?? argv.includes('--restart');
  const noOpen = options.noOpen ?? argv.includes('--no-open');
  const serverPath = options.serverPath ?? path.join(root, 'manager', 'src', 'server.mjs');
  const runtime = path.join(root, 'manager', 'runtime');
  await mkdir(runtime, { recursive: true });

  const restartId = restart ? await stopExisting(runtime) : null;
  try {
    return await launchInstance({ root, runtime, serverPath, options, noOpen, restartId });
  } catch (error) {
    if (restartId) await recoverRestart(runtime, restartId, new WindowsProxy(runtime));
    throw error;
  }
}

async function launchInstance({ root, runtime, serverPath, options, noOpen, restartId }) {
  let instance = await findInstance(runtime);
  if (!instance) {
    const owner = await readJson(path.join(runtime, 'manager.lock'), null).catch(() => null);
    const starting = isAlive(owner?.pid);
    if (!starting) {
      const log = await open(path.join(runtime, 'manager.log'), 'w');
      try {
        const args = restartId ? [serverPath, '--proxy-restart=' + restartId] : [serverPath];
        const child = spawn(process.execPath, args, {
          cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd],
          env: options.env ?? process.env,
        });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
      } finally { await log.close(); }
    }
    for (let attempt = 0; attempt < 80 && !instance; attempt++) {
      await pause(250);
      instance = await findInstance(runtime);
    }
  }
  if (!instance) throw new Error(`管理器未能启动，请查看 ${path.join(runtime, 'manager.log')}`);
  const url = `http://127.0.0.1:${instance.port}`;
  if (restartId) {
    // Listening on the management port alone does not mean the proxy is ready.
    const deadline = Date.now() + RESTART_LIMIT_MS;
    while (true) {
      const response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(2000) });
      const health = await response.json();
      if (health.instanceId !== instance.instanceId || health.phase === 'error') {
        throw new Error('代理交接失败，请在管理页检查代理状态和日志。');
      }
      if (health.phase === 'running') break;
      if (Date.now() >= deadline) throw new Error('等待重启后的代理就绪超时。');
      await pause(150);
    }
  }
  console.log(url);
  if (!noOpen) {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' });
    browser.once('error', () => console.error(`浏览器未能自动打开，请访问 ${url}`));
    browser.unref();
  }
  return instance;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  launch().catch(error => { console.error(error.message); process.exitCode = 1; });
}
