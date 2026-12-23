import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeFile } from '../core/processes.mjs';
import { getWinHelperClient } from './win-native.mjs';

const helper = fileURLToPath(new URL('./windows-startup.ps1', import.meta.url));

export class WindowsStartup {
  constructor(root, options = {}) {
    this.root = root;
    this.runtimeDirectory = options.runtimeDirectory ?? path.join(root, 'manager', 'runtime');
    this.launch = path.join(root, 'manager', 'launch.mjs');
    this.execute = options.execute ?? executeFile;
    this.useNativeHelper = options.nativeHelper ?? (!options.execute && process.platform === 'win32');
    this.helperClient = options.helperClient ?? (this.useNativeHelper ? getWinHelperClient(this.runtimeDirectory) : null);
  }
  async action(action) {
    if (process.platform !== 'win32') throw new Error('登录自启仅支持 Windows。');
    try {
      let result = null;
      if (this.helperClient) {
        try {
          result = await this.helperClient.call('startup', {
            Action: action,
            NodePath: process.execPath,
            LaunchPath: this.launch,
            ScriptPath: helper,
          }, { timeoutMs: 15000 });
        } catch (helperError) {
          if (helperError.fromHelper) throw helperError;
          result = null;
        }
      }
      if (!result) {
        const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper,
          '-Action', action, '-NodePath', process.execPath, '-LaunchPath', this.launch];
        const { stdout } = await this.execute('powershell.exe', args, { timeout: 15000, maxBuffer: 1024 * 1024 });
        result = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
      }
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
