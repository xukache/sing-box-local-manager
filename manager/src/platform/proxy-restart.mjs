import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readJson, writeJson } from '../core/config.mjs';
import { WindowsProxy } from './proxy.mjs';

export const RESTART_LIMIT_MS = 15_000;
const ticketName = /^proxy-restart-([0-9a-f-]{36})\.json$/;

function location(runtime, id) {
  const name = 'proxy-restart-' + id + '.json';
  if (!ticketName.test(name)) throw new Error('代理交接标识无效。');
  return path.join(runtime, name);
}

// The old manager waits for a separate process before stopping its kernel.
// The guard survives both the manager and the launcher, including failed upgrades.
export async function launchGuard(runtime, id) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), runtime, id], {
    detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let timer;
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('代理恢复看护进程未能启动。'));
      timer = setTimeout(fail, 4000);
      child.once('error', fail);
      child.once('exit', fail);
      child.once('message', message => message === 'ready' ? resolve() : fail());
    });
  } finally {
    clearTimeout(timer);
    if (child.connected) child.disconnect();
    child.unref();
  }
}

export async function beginRestart(runtime, port, guard = launchGuard) {
  const id = randomUUID();
  const deadline = Date.now() + RESTART_LIMIT_MS;
  const file = location(runtime, id);
  await writeJson(file, { port, deadline });
  try {
    await guard(runtime, id);
    return { id, port, deadline };
  } catch (error) {
    await unlink(file).catch(() => {});
    throw error;
  }
}

export async function readRestart(runtime, id) {
  const ticket = await readJson(location(runtime, id), null);
  if (!ticket || !Number.isInteger(ticket.port) || !Number.isSafeInteger(ticket.deadline)
      || ticket.deadline > Date.now() + RESTART_LIMIT_MS) return null;
  return { id, port: ticket.port, deadline: ticket.deadline };
}

// Deleting the pending file and renaming it for recovery are mutually exclusive.
// A late guard must never restore a later session's Windows settings.
export async function finishRestart(runtime, id) {
  const file = location(runtime, id);
  try { await unlink(file); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const until = Date.now() + RESTART_LIMIT_MS;
  const prefix = path.basename(file) + '.recovering-';
  while (true) {
    const claim = (await readdir(runtime)).find(name => name.startsWith(prefix));
    if (!claim) break;
    const pid = Number(claim.slice(prefix.length));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('代理恢复进程标识无效。');
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code === 'ESRCH') {
        // The next cold start will use the original recovery journal.
        await unlink(path.join(runtime, claim)).catch(e => { if (e.code !== 'ENOENT') throw e; });
        break;
      }
    }
    if (Date.now() >= until) throw new Error('系统代理恢复尚未完成，请检查恢复记录。');
    await delay(100);
  }
  return false;
}

export async function recoverRestart(runtime, id, proxy) {
  const file = location(runtime, id);
  const claim = file + '.recovering-' + process.pid;
  try { await rename(file, claim); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await finishRestart(runtime, id);
    return;
  }
  try { return await proxy.restore(); }
  finally { await unlink(claim); }
}

export async function clearOldRestarts(runtime) {
  for (const name of await readdir(runtime)) {
    const match = ticketName.exec(name.replace(/\.recovering-\d+$/, ''));
    if (match) await finishRestart(runtime, match[1]);
  }
}

export async function watchRestart(runtime, id, proxy, ready) {
  const ticket = await readRestart(runtime, id);
  if (!ticket) return;
  ready?.();
  while (Date.now() < ticket.deadline) {
    await delay(Math.min(250, ticket.deadline - Date.now()));
    if (!await readRestart(runtime, id)) return;
  }
  const result = await recoverRestart(runtime, id, proxy);
  if (result) {
    const note = result.conflict ? '保留外部代理设置' : '已执行原始设置恢复';
    await appendFile(path.join(runtime, 'controller.log'), new Date().toISOString() + ' WARN 重启超过 15 秒，' + note + '。\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [, , runtime, id] = process.argv;
  watchRestart(runtime, id, new WindowsProxy(runtime), () => process.send?.('ready'))
    .catch(async () => {
      await appendFile(path.join(runtime, 'controller.log'), new Date().toISOString() +
        ' ERROR 重启看护失败，请检查系统代理恢复记录。\n').catch(() => {});
      process.exitCode = 1;
    });
}
