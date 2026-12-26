import { access, rm } from 'node:fs/promises';
import path from 'node:path';
import { executeFile } from '../core/processes.mjs';
import { readJson, writeJson } from '../core/config.mjs';

const registryKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const registryNames = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL', 'AutoDetect'];
const bypassPattern = /^(\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const kindToRegType = { String: 'REG_SZ', ExpandString: 'REG_EXPAND_SZ', DWord: 'REG_DWORD' };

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

function parseJournalGroup(group) {
  if (!group || typeof group !== 'object') throw new Error('Invalid proxy recovery record.');
  const parsed = {};
  for (const name of registryNames) {
    const entry = group[name];
    if (!entry || typeof entry !== 'object' || !['String', 'ExpandString', 'DWord'].includes(entry.kind)) {
      throw new Error('Invalid proxy recovery record.');
    }
    const exists = Boolean(entry.exists);
    const value = exists && entry.kind === 'DWord' ? Number(entry.value) : (entry.value ?? null);
    parsed[name] = { exists, kind: entry.kind, value };
  }
  return parsed;
}

function isPartialApplication(actual, record) {
  if (record.phase !== 'applying') return false;
  const oldGroup = record.previousExpected ?? record.before;
  return registryNames.every(name => sameValue(actual[name], oldGroup[name]) || sameValue(actual[name], record.expected[name]));
}

export class WindowsProxy {
  constructor(runtimeDirectory, options = {}) {
    this.runtimeDirectory = runtimeDirectory;
    this.journal = path.join(runtimeDirectory, 'proxy-recovery.json');
    this.execute = options.execute ?? executeFile;
    this.cached = { available: true, owned: false, enabled: false, recoveryPending: false };
    this.checkedAt = 0;
  }
  async readValues() {
    const { stdout } = await this.execute('reg.exe', ['query', registryKey], { timeout: 15000, maxBuffer: 1024 * 1024 });
    return parseRegistryQuery(stdout);
  }
  async writeValues(targetValues, currentValues = null) {
    for (const name of registryNames) {
      const entry = targetValues[name];
      if (currentValues && sameValue(currentValues[name], entry)) continue;
      if (entry.exists) {
        const regType = kindToRegType[entry.kind];
        if (!regType) throw new Error(`Unsupported registry value kind: ${entry.kind}`);
        const data = entry.kind === 'DWord' ? String(Math.trunc(Number(entry.value))) : String(entry.value ?? '');
        await this.execute('reg.exe', ['add', registryKey, '/v', name, '/t', regType, '/d', data, '/f'], { timeout: 15000, maxBuffer: 1024 * 1024 });
      } else if (!currentValues || currentValues[name]?.exists) {
        await this.execute('reg.exe', ['delete', registryKey, '/v', name, '/f'], { timeout: 15000, maxBuffer: 1024 * 1024 });
      }
    }
  }
  async readJournal() {
    const raw = await readJson(this.journal, null);
    if (!raw) return null;
    if (raw.schema !== 1) throw new Error('Unrecognized proxy recovery record.');
    const record = {
      schema: 1,
      phase: raw.phase === 'applying' ? 'applying' : 'active',
      before: parseJournalGroup(raw.before),
      expected: parseJournalGroup(raw.expected),
    };
    if (raw.previousExpected) record.previousExpected = parseJournalGroup(raw.previousExpected);
    return record;
  }
  async ownsPort(port) {
    const record = await this.readJournal();
    if (!record || record.phase !== 'active' || record.expected.ProxyEnable.value !== 1 ||
        record.expected.ProxyServer.value !== `http=127.0.0.1:${port};https=127.0.0.1:${port}`) return false;
    return valuesMatch(await this.readValues(), record.expected);
  }
  async restoreInternal() {
    const record = await this.readJournal();
    if (!record) return { restored: false, conflict: false };
    const actual = await this.readValues();
    if (valuesMatch(actual, record.before)) {
      await rm(this.journal, { force: true });
      return { restored: false, conflict: false };
    }
    if (!valuesMatch(actual, record.expected) && !isPartialApplication(actual, record)) {
      await rm(this.journal, { force: true });
      return { restored: false, conflict: true };
    }
    await this.writeValues(record.before, actual);
    await rm(this.journal, { force: true });
    return { restored: true, conflict: false };
  }
  async action(action, port, domains = []) {
    if (process.platform !== 'win32') throw new Error('系统代理控制仅支持 Windows。');
    try {
      if (action === 'status') {
        const values = await this.readValues();
        const journal = await readJson(this.journal, null);
        const enabled = values.ProxyEnable.exists && Number(values.ProxyEnable.value) === 1;
        this.cached = { ...this.cached, available: true, enabled, server: values.ProxyServer.exists ? String(values.ProxyServer.value) : '', owned: journal?.schema === 1 && valuesMatch(values, journal.expected), recoveryPending: journal?.schema === 1, error: undefined };
        this.checkedAt = Date.now();
        return this.cached;
      }

      let extra = {};
      if (action === 'restore') {
        extra = await this.restoreInternal();
      } else if (action === 'enable') {
        const numericPort = Number(port);
        if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) throw new Error('Invalid proxy port.');
        for (const item of domains) {
          if (typeof item !== 'string' || item.length > 255 || !bypassPattern.test(item)) {
            throw new Error('Invalid bypass domains.');
          }
        }
        const record = await this.readJournal();
        const actual = await this.readValues();
        if (record && !valuesMatch(actual, record.expected)) {
          throw new Error('Proxy settings were changed externally. Restore the recovery record before enabling again.');
        }
        const before = record ? record.before : actual;
        const previousExpected = record ? record.expected : null;
        const expected = {
          ProxyEnable: { exists: true, kind: 'DWord', value: 1 },
          ProxyServer: { exists: true, kind: 'String', value: `http=127.0.0.1:${numericPort};https=127.0.0.1:${numericPort}` },
          ProxyOverride: { exists: true, kind: 'String', value: `<local>;localhost;127.*;[::1]${domains.length ? `;${domains.join(';')}` : ''}` },
          AutoConfigURL: { exists: false, kind: 'String', value: null },
          AutoDetect: { exists: true, kind: 'DWord', value: 0 },
        };
        if (!record || !valuesMatch(actual, expected)) {
          const next = { schema: 1, phase: 'applying', before, expected };
          if (previousExpected) next.previousExpected = previousExpected;
          await writeJson(this.journal, next);
          try {
            await this.writeValues(expected, actual);
            const verified = await this.readValues();
            if (!valuesMatch(verified, expected)) throw new Error('Windows proxy settings could not be verified after applying.');
            await writeJson(this.journal, { schema: 1, phase: 'active', before, expected });
          } catch (applyError) {
            try { await this.restoreInternal(); }
            catch (recoveryError) { throw new Error(`${applyError.message}; Proxy recovery failed: ${recoveryError.message}`); }
            throw applyError;
          }
        }
      } else {
        throw new Error(`Unknown proxy action: ${action}`);
      }

      const current = await this.readValues();
      const finalRecord = await readJson(this.journal, null);
      const enabled = current.ProxyEnable.exists && Number(current.ProxyEnable.value) === 1;
      const result = {
        ...extra,
        enabled,
        server: current.ProxyServer.exists ? String(current.ProxyServer.value) : '',
        owned: finalRecord?.schema === 1 && valuesMatch(current, finalRecord.expected),
        recoveryPending: finalRecord?.schema === 1,
      };
      this.cached = { ...this.cached, ...result, available: true, error: undefined };
      if (action === 'enable' || result.restored) {
        this.cached.writable = true;
        this.cached.writeError = undefined;
      }
      this.checkedAt = Date.now();
      return this.cached;
    } catch (error) {
      let detail = error.message;
      const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
      try { detail = JSON.parse(error.stdout?.trim()).error ?? detail; } catch {
        if (stderr) detail = stderr;
      }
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
