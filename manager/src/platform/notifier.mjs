import { fileURLToPath } from 'node:url';
import { executeFile } from '../core/processes.mjs';
import { getWinHelperClient } from './win-native.mjs';

const helper = fileURLToPath(new URL('./windows-notify.ps1', import.meta.url));

export class WindowsNotifier {
  constructor(options = {}) {
    this.execute = options.execute ?? executeFile;
    this.platform = options.platform ?? process.platform;
    this.runtimeDirectory = options.runtimeDirectory ?? null;
    this.useNativeHelper = options.nativeHelper ?? (!options.execute && this.platform === 'win32' && Boolean(this.runtimeDirectory));
    this.helperClient = options.helperClient ?? (this.useNativeHelper ? getWinHelperClient(this.runtimeDirectory) : null);
    this.traySender = options.traySender ?? null;
  }
  setTraySender(sender) {
    this.traySender = typeof sender === 'function' ? sender : null;
  }
  async send(title, message) {
    const cleanTitle = String(title ?? 'sing-box 管理器').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
    const cleanMessage = String(message ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);
    if (!cleanMessage) return { ok: false, skipped: true };
    if (this.platform !== 'win32') return { ok: false, skipped: true, reason: 'non-windows' };
    if (this.traySender) {
      try {
        const sent = await this.traySender(cleanTitle, cleanMessage);
        if (sent) return { ok: true, channel: 'tray' };
      } catch {}
    }
    if (this.helperClient) {
      try {
        const result = await this.helperClient.call('notify', { Title: cleanTitle, Message: cleanMessage }, { timeoutMs: 8000 });
        if (result?.ok) return result;
      } catch {}
    }
    try {
      const args = [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', helper,
        '-Title', cleanTitle,
        '-Message', cleanMessage,
      ];
      const { stdout } = await this.execute('powershell.exe', args, { timeout: 12000, windowsHide: true, maxBuffer: 512 * 1024 });
      try { return JSON.parse(stdout.replace(/^\uFEFF/, '').trim()); }
      catch { return { ok: true }; }
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
}
