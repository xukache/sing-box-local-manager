import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureNativeExecutable } from './win-native.mjs';

const TRAY_SOURCE = fileURLToPath(new URL('./win-tray.cs', import.meta.url));
const TRAY_REFERENCES = ['System.Windows.Forms.dll', 'System.Drawing.dll', 'System.Web.Extensions.dll'];

export class WindowsTray {
  constructor(runtimeDirectory, options = {}) {
    this.runtimeDirectory = runtimeDirectory;
    this.sourcePath = options.sourcePath ?? TRAY_SOURCE;
    this.references = options.references ?? TRAY_REFERENCES;
    this.execute = options.execute;
    this.spawn = options.spawn ?? spawn;
    this.onLog = options.onLog ?? (() => {});
    this.child = null;
    this.stopped = false;
  }

  async start({ port, token, parentPid = process.pid }) {
    if (process.platform !== 'win32' || this.stopped) return false;
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return true;
    try {
      const exePath = await ensureNativeExecutable({
        name: 'win-tray',
        sourcePath: this.sourcePath,
        runtimeDirectory: this.runtimeDirectory,
        target: 'winexe',
        references: this.references,
        ...(this.execute ? { execute: this.execute } : {}),
      });
      if (!exePath || this.stopped) return false;

      const child = this.spawn(exePath, [], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
      this.child = child;
      child.stdin.on('error', () => {});
      child.once('exit', () => {
        if (this.child === child) this.child = null;
      });
      child.unref?.();
      this.send({ type: 'init', port, token, parentPid });
      this.onLog('INFO', 'Windows 系统托盘已启动。');
      return true;
    } catch (error) {
      this.onLog('WARN', `Windows 系统托盘未能启动：${error.message}`);
      return false;
    }
  }

  send(payload) {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null || this.child.stdin.destroyed) {
      return false;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  notify(title, message) {
    return this.send({ type: 'notify', title, message });
  }

  refresh() {
    return this.send({ type: 'refresh' });
  }

  async stop() {
    this.stopped = true;
    const child = this.child;
    if (!child) return;
    this.child = null;
    if (child.exitCode === null && child.signalCode === null) {
      child.ref?.();
      try {
        if (!child.stdin.destroyed) {
          child.stdin.end(`${JSON.stringify({ type: 'quit' })}\n`);
        }
      } catch {}
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 600);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill(); } catch {}
    }
  }
}
