import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { executeFile } from '../core/processes.mjs';

const HELPER_SOURCE = fileURLToPath(new URL('./win-helper.cs', import.meta.url));
const HELPER_REFERENCES = ['System.Web.Extensions.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll'];

const CSC_CANDIDATES = [
  () => path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  () => path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];

const buildLocks = new Map();
const helperClients = new Map();
let cachedCompiler = undefined;

export async function findCscCompiler() {
  if (process.platform !== 'win32') return null;
  if (cachedCompiler !== undefined) return cachedCompiler;
  for (const resolvePath of CSC_CANDIDATES) {
    const candidate = resolvePath();
    try {
      await access(candidate);
      cachedCompiler = candidate;
      return candidate;
    } catch {}
  }
  cachedCompiler = null;
  return null;
}

export function resetCompilerCache() {
  cachedCompiler = undefined;
}

/**
 * Compile a C# 5 source file once into runtimeDirectory using Windows' built-in csc.exe.
 * Rebuilds automatically only when the source hash or compiler flags change.
 */
export async function ensureNativeExecutable({
  name,
  sourcePath,
  runtimeDirectory,
  target = 'exe',
  references = [],
  execute = executeFile,
}) {
  if (process.platform !== 'win32') return null;
  const compiler = await findCscCompiler();
  if (!compiler) return null;

  const exePath = path.join(runtimeDirectory, `${name}.exe`);
  const hashPath = path.join(runtimeDirectory, `${name}.sha256`);
  const lockKey = path.resolve(exePath).toLowerCase();

  const existing = buildLocks.get(lockKey);
  if (existing) return existing;

  const task = (async () => {
    const source = await readFile(sourcePath, 'utf8');
    const fingerprint = createHash('sha256')
      .update(`${target}|${references.join(',')}|`)
      .update(source)
      .digest('hex');

    try {
      const [savedHash] = await Promise.all([
        readFile(hashPath, 'utf8'),
        access(exePath),
      ]);
      if (savedHash.trim() === fingerprint) return exePath;
    } catch {}

    await mkdir(runtimeDirectory, { recursive: true });
    const tempExe = path.join(runtimeDirectory, `${name}.${process.pid}.${Date.now()}.tmp.exe`);
    const args = [
      '/nologo',
      '/utf8output',
      '/optimize+',
      `/target:${target}`,
      `/out:${tempExe}`,
      ...references.map(ref => `/reference:${ref}`),
      sourcePath,
    ];
    try {
      await execute(compiler, args, { timeout: 30000, maxBuffer: 1024 * 1024 });
      try {
        await rename(tempExe, exePath);
      } catch (moveError) {
        await rm(tempExe, { force: true }).catch(() => {});
        try {
          await access(exePath);
          return exePath;
        } catch {
          throw moveError;
        }
      }
      await writeFile(hashPath, `${fingerprint}\n`, 'utf8');
      return exePath;
    } catch (error) {
      await rm(tempExe, { force: true }).catch(() => {});
      throw error;
    }
  })().finally(() => {
    buildLocks.delete(lockKey);
  });

  buildLocks.set(lockKey, task);
  return task;
}

export class WinHelperClient {
  constructor(runtimeDirectory, options = {}) {
    this.runtimeDirectory = runtimeDirectory;
    this.sourcePath = options.sourcePath ?? HELPER_SOURCE;
    this.references = options.references ?? HELPER_REFERENCES;
    this.execute = options.execute ?? executeFile;
    this.child = null;
    this.rl = null;
    this.starting = null;
    this.pending = new Map();
    this.seq = 0;
    this.unavailable = false;
    this.closed = false;
  }

  updateRefState() {
    if (!this.child) return;
    const method = this.pending.size > 0 ? 'ref' : 'unref';
    this.child[method]?.();
    this.child.stdin?.[method]?.();
    this.child.stdout?.[method]?.();
  }

  failAllPending(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  cleanupChild(reason) {
    const child = this.child;
    this.child = null;
    if (this.rl) {
      try { this.rl.close(); } catch {}
      this.rl = null;
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.kill(); } catch {}
    }
    if (reason) this.failAllPending(reason);
  }

  async ensureStarted() {
    if (this.closed) throw new Error('原生助手已关闭。');
    if (this.unavailable) return null;
    if (this.child && this.child.exitCode === null && this.child.signalCode === null && !this.child.stdin.destroyed) {
      return this.child;
    }
    if (this.starting) return this.starting;

    this.starting = (async () => {
      let exePath;
      try {
        exePath = await ensureNativeExecutable({
          name: 'win-helper',
          sourcePath: this.sourcePath,
          runtimeDirectory: this.runtimeDirectory,
          target: 'exe',
          references: this.references,
          execute: this.execute,
        });
      } catch {
        this.unavailable = true;
        return null;
      }
      if (!exePath) {
        this.unavailable = true;
        return null;
      }

      const child = spawn(exePath, ['--daemon'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      this.child = child;
      this.rl = createInterface({ input: child.stdout });
      this.rl.on('line', line => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg;
        try { msg = JSON.parse(trimmed); } catch { return; }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        this.updateRefState();
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(Object.assign(new Error(msg.error || '原生助手执行失败。'), { fromHelper: true }));
      });
      child.once('exit', (code, signal) => {
        if (this.child !== child) return;
        this.cleanupChild(new Error(`原生助手意外退出（${code ?? signal ?? 'unknown'}）。`));
      });
      child.once('error', error => {
        if (this.child !== child) return;
        this.cleanupChild(error);
      });
      child.stdin.on('error', () => {});
      this.updateRefState();
      return child;
    })().finally(() => {
      this.starting = null;
    });

    return this.starting;
  }

  async warm() {
    if (process.platform !== 'win32' || this.closed || this.unavailable) return false;
    try {
      const result = await this.call('ping', {}, { timeoutMs: 20000 });
      return Boolean(result?.ok);
    } catch {
      return false;
    }
  }

  async call(command, args = {}, options = {}) {
    const child = await this.ensureStarted();
    if (!child) return null;
    const timeoutMs = options.timeoutMs ?? 15000;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.cleanupChild(new Error('命令执行超时。'));
        reject(new Error('命令执行超时。'));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.updateRefState();
      try {
        child.stdin.write(`${JSON.stringify({ id, command, args })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        this.cleanupChild(error);
        reject(error);
      }
    });
  }

  async close() {
    this.closed = true;
    const child = this.child;
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) {
      child.ref?.();
      try {
        if (!child.stdin.destroyed) {
          child.stdin.end(`${JSON.stringify({ id: ++this.seq, command: 'quit' })}\n`);
        }
      } catch {}
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch {}
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 1000);
          child.once('exit', () => { clearTimeout(timer); resolve(); });
        });
      }
    }
    this.cleanupChild(new Error('原生助手已关闭。'));
  }
}

export function getWinHelperClient(runtimeDirectory) {
  if (process.platform !== 'win32' || !runtimeDirectory) return null;
  const key = path.resolve(runtimeDirectory).toLowerCase();
  let client = helperClients.get(key);
  if (!client || client.closed) {
    client = new WinHelperClient(runtimeDirectory);
    helperClients.set(key, client);
  }
  return client;
}

export async function closeWinHelperClient(runtimeDirectory) {
  if (!runtimeDirectory) return;
  const key = path.resolve(runtimeDirectory).toLowerCase();
  const client = helperClients.get(key);
  if (!client) return;
  helperClients.delete(key);
  await client.close();
}
