import { spawn } from 'node:child_process';
import { open, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';

// File-backed output also works on Windows accounts that restrict named pipes.
export async function executeFile(executable, args, options = {}) {
  const directory = path.join(tmpdir(), `sing-box-manager-${process.pid}`);
  await mkdir(directory, { recursive: true });
  const prefix = path.join(directory, randomBytes(8).toString('hex'));
  const outPath = `${prefix}.out`;
  const errPath = `${prefix}.err`;
  const stdoutHandle = await open(outPath, 'w', 0o600);
  const stderrHandle = await open(errPath, 'w', 0o600);
  let timer;
  let timeoutError;
  let failure;
  try {
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(executable, args, { cwd: options.cwd, windowsHide: true, stdio: ['ignore', stdoutHandle.fd, stderrHandle.fd] });
        child.once('error', reject);
        child.once('close', (code, signal) => {
          if (timeoutError) reject(timeoutError);
          else if (code !== 0) reject(new Error(`命令执行失败（${code ?? signal}）。`));
          else resolve();
        });
        timer = setTimeout(() => { timeoutError = new Error('命令执行超时。'); child.kill(); }, options.timeout ?? 15000);
      });
    } catch (error) { failure = error; }
    const limit = options.maxBuffer ?? 1024 * 1024;
    const readOutput = async file => {
      if ((await stat(file)).size > limit) throw new Error('命令输出超过限制。');
      return readFile(file, 'utf8');
    };
    const [stdout, stderr] = await Promise.all([readOutput(outPath), readOutput(errPath)]);
    if (failure) throw Object.assign(failure, { stdout, stderr });
    return { stdout, stderr };
  } finally {
    clearTimeout(timer);
    await Promise.allSettled([stdoutHandle.close(), stderrHandle.close()]);
    await Promise.allSettled([rm(outPath, { force: true }), rm(errPath, { force: true })]);
  }
}

export async function tailFile(file, onLine) {
  const handle = await open(file, 'r');
  const decoder = new StringDecoder('utf8');
  let position = 0;
  let pendingText = '';
  let pending;
  let closed = false;
  const flush = () => {
    if (closed) return Promise.resolve();
    if (pending) return pending;
    pending = (async () => {
      for (let batch = 0; batch < 8; batch++) {
        const buffer = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        pendingText += decoder.write(buffer.subarray(0, bytesRead));
        const lines = pendingText.split(/\r?\n/); pendingText = lines.pop();
        for (const line of lines) if (line.trim()) onLine(line);
        if (pendingText.length > 12000) { onLine(pendingText.slice(0, 3000)); pendingText = ''; }
      }
    })().finally(() => { pending = null; });
    return pending;
  };
  const timer = setInterval(() => { void flush().catch(() => {}); }, 250);
  timer.unref();
  return {
    flush,
    async close() {
      clearInterval(timer); await flush(); closed = true;
      pendingText += decoder.end(); if (pendingText.trim()) onLine(pendingText);
      await handle.close();
    },
  };
}
