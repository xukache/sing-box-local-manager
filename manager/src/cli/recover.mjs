import path from 'node:path';
import { rootDirectory, readJson } from '../core/config.mjs';
import { WindowsProxy } from '../platform/proxy.mjs';
import { closeWinHelperClient } from '../platform/win-native.mjs';

const runtime = path.join(rootDirectory, 'manager', 'runtime');
try {
  const instance = await readJson(path.join(runtime, 'instance.json'), null);
  let running = false;
  if (Number.isInteger(instance?.port)) {
    try {
      const response = await fetch(`http://127.0.0.1:${instance.port}/api/health`, { signal: AbortSignal.timeout(1000) });
      const result = await response.json();
      running = result.instanceId === instance.instanceId;
    } catch {}
  }
  if (running) throw new Error('管理器正在运行，请在管理页的设置中恢复系统代理。');
  const result = await new WindowsProxy(runtime).restore();
  console.log(result.conflict ? '当前系统代理已经由其他程序修改，已保留当前设置。' : result.restored ? '已恢复此前的系统代理设置。' : '没有需要恢复的系统代理记录。');
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await closeWinHelperClient(runtime).catch(() => {}); }
