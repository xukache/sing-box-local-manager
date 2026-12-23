import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeFile } from '../core/processes.mjs';

const helper = fileURLToPath(new URL('./windows-startup.ps1', import.meta.url));

export class WindowsStartup {
  constructor(root, options = {}) {
    this.launch = path.join(root, 'manager', 'launch.mjs');
    this.execute = options.execute ?? executeFile;
  }
  async action(action) {
    if (process.platform !== 'win32') throw new Error('登录自启仅支持 Windows。');
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper,
      '-Action', action, '-NodePath', process.execPath, '-LaunchPath', this.launch];
    try {
      const { stdout } = await this.execute('powershell.exe', args, { timeout: 15000, maxBuffer: 1024 * 1024 });
      const result = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
      if (result.error) throw new Error(result.error);
      return { ...result, available: true };
    } catch (error) {
      let detail = error.message;
      try { detail = JSON.parse(error.stdout?.trim()).error ?? detail; } catch {}
      throw new Error(`登录自启操作失败：${detail}`);
    }
  }
  async status() {
    try { return await this.action('status'); }
    catch (error) { return { enabled: false, available: false, error: error.message }; }
  }
  set(enabled) { return this.action(enabled ? 'enable' : 'disable'); }
}
