import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeFile } from '../core/processes.mjs';
import { readJson } from '../core/config.mjs';
import { getWinHelperClient } from './win-native.mjs';

const helper = fileURLToPath(new URL('./windows-proxy.ps1', import.meta.url));
const registryKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const registryNames = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL', 'AutoDetect'];

export function parseRegistryQuery(output) {
  if (typeof output !== 'string' || !output.toLowerCase().includes('hkey_current_user\\software\\microsoft\\windows\\currentversion\\internet settings')) throw new Error('Windows Internet Settings is unavailable.');
  const values = Object.fromEntries(registryNames.map(name => [name, { exists: false, kind: 'String', value: null }]));
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s+(ProxyEnable|ProxyServer|ProxyOverride|AutoConfigURL|AutoDetect)\s+(REG_SZ|REG_EXPAND_SZ|REG_DWORD)\s*(.*)$/i.exec(line);
    if (!match) continue;
    const name = registryNames.find(value => value.toLowerCase() === match[1].toLowerCase());
    const kind = { REG_SZ: 'String', REG_EXPAND_SZ: 'ExpandString', REG_DWORD: 'DWord' }[match[2].toUpperCase()];
    let value = match[3];
    if (kind === 'DWord') {
      if (/^0x[\da-f]+$/i.test(value)) value = Number.parseInt(value.slice(2), 16);
      else if (/^\d+$/.test(value)) value = Number(value);
      else throw new Error(`Windows 注册表值 ${name} 格式无效。`);
    }
    values[name] = { exists: true, kind, value };
  }
  return values;
}

function sameValue(left, right) {
  return left.exists === right.exists && (!left.exists || (left.kind === right.kind && String(left.value) === String(right.value)));
}

function valuesMatch(actual, expected) {
  if (!expected || typeof expected !== 'object') return false;
  return registryNames.every(name => {
    const current = actual[name]; const reference = expected[name];
    if (!reference) return false;
    if (name === 'AutoDetect') {
      const currentOff = !current.exists || (current.kind === 'DWord' && Number(current.value) === 0);
      const expectedOff = !reference.exists || (reference.kind === 'DWord' && Number(reference.value) === 0);
      if (currentOff && expectedOff) return true;
    }
    return sameValue(current, reference);
  });
}

export class WindowsProxy {
  constructor(runtimeDirectory, options = {}) {
    this.runtimeDirectory = runtimeDirectory;
    this.journal = path.join(runtimeDirectory, 'proxy-recovery.json');
    this.execute = options.execute ?? executeFile;
    this.useNativeHelper = options.nativeHelper ?? (!options.execute && process.platform === 'win32');
    this.helperClient = options.helperClient ?? (this.useNativeHelper ? getWinHelperClient(runtimeDirectory) : null);
    this.cached = { available: true, owned: false, enabled: false, recoveryPending: false };
    this.checkedAt = 0;
  }
  async action(action, port, domains = []) {
    if (process.platform !== 'win32') throw new Error('系统代理控制仅支持 Windows。');
    try {
      if (action === 'status') {
        const { stdout } = await this.execute('reg.exe', ['query', registryKey], { timeout: 15000, maxBuffer: 1024 * 1024 });
        const values = parseRegistryQuery(stdout);
        const journal = await readJson(this.journal, null);
        const enabled = values.ProxyEnable.exists && Number(values.ProxyEnable.value) === 1;
        this.cached = { ...this.cached, available: true, enabled, server: values.ProxyServer.exists ? String(values.ProxyServer.value) : '', owned: journal?.schema === 1 && valuesMatch(values, journal.expected), recoveryPending: journal?.schema === 1, error: undefined };
        this.checkedAt = Date.now();
        return this.cached;
      }
      let result = null;
      if (this.helperClient) {
        const helperArgs = { Action: action, Journal: this.journal };
        if (port) helperArgs.Port = String(port);
        if (action === 'enable' && domains.length) helperArgs.Bypass = domains.join(';');
        try {
          result = await this.helperClient.call('proxy', helperArgs, { timeoutMs: 15000 });
        } catch (helperError) {
          if (helperError.fromHelper) throw helperError;
          // Fall back to PowerShell helper if the resident native helper could not run.
          result = null;
        }
      }
      if (!result) {
        const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', action, '-Journal', this.journal];
        if (port) args.push('-Port', String(port));
        if (action === 'enable' && domains.length) args.push('-Bypass', domains.join(';'));
        const { stdout } = await this.execute('powershell.exe', args, { timeout: 15000, maxBuffer: 1024 * 1024 });
        result = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
      }
      if (result.error) throw new Error(result.error);
      this.cached = { ...this.cached, ...result, available: true, error: undefined };
      if (action === 'enable' || result.restored) {
        this.cached.writable = true;
        this.cached.writeError = undefined;
      }
      this.checkedAt = Date.now();
      return this.cached;
    } catch (error) {
      let detail = error.message;
      try { detail = JSON.parse(error.stdout?.trim()).error ?? detail; } catch {}
      if (action === 'status') this.cached = { ...this.cached, available: false, error: detail };
      else {
        // Read access can still work when Windows refuses a settings change.
        await this.action('status').catch(() => {});
        this.cached = { ...this.cached, writable: false, writeError: detail };
      }
      this.checkedAt = Date.now();
      throw new Error(`Windows 系统代理操作失败：${detail}`);
    }
  }
  async status() {
    if (Date.now() - this.checkedAt < 8000) return this.cached;
    if (!this.pending) this.pending = this.action('status').catch(() => this.cached).finally(() => { this.pending = null; });
    return this.pending;
  }
  enable(port, domains = []) { return this.action('enable', port, domains); }
  async restore() {
    try { await access(this.journal); }
    catch (error) {
      if (error.code === 'ENOENT') { this.cached = { ...this.cached, owned: false, recoveryPending: false }; return { restored: false, conflict: false }; }
      throw error;
    }
    return this.action('restore');
  }
}
