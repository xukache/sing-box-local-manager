import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rootDirectory, discover, runtimeConfig, createRedactor } from '../core/config.mjs';
import { parseSubscription } from '../subscriptions/format.mjs';
import { composeSubscription } from '../subscriptions/config.mjs';
import { prepareClashImport } from '../subscriptions/clash-clean.mjs';
import { executeFile } from '../core/processes.mjs';

const input = process.argv[2];
if (!input) {
  console.error('用法: node manager/convert-clash-import.mjs <clash.yaml> [output.yaml]');
  process.exit(1);
}
const output = process.argv[3] ?? `${input.replace(/\.(ya?ml)$/i, '')}.import.yaml`;
const prepared = prepareClashImport(await readFile(input, 'utf8'));
if (!prepared) throw new Error('输入文件不是包含 proxies 的 Clash YAML。');
const { content: text, notes, document: cleaned } = prepared;

const parsed = await parseSubscription(text);
const base = await discover();
const composed = composeSubscription(base.source, parsed);

const directory = await mkdtemp(path.join(tmpdir(), 'singbox-clash-import '));
try {
  const file = path.join(directory, 'config.json');
  await writeFile(file, JSON.stringify(runtimeConfig(composed, rootDirectory, 'candidate-check')), { mode: 0o600 });
  try {
    await executeFile(base.executable, ['check', '-c', file], { cwd: rootDirectory, timeout: 20000 });
  } catch (error) {
    const message = createRedactor(composed)(error.stderr || error.stdout || error.message);
    throw new Error(`sing-box check 失败：${message.slice(0, 1000)}`);
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}

await writeFile(output, text, { mode: 0o600 });

console.log(`节点 ${cleaned.proxies.length}，分组 ${(cleaned['proxy-groups'] ?? []).length}，规则 ${(cleaned.rules ?? []).length}`);
for (const note of notes) console.log(`- ${note}`);
console.log(`sing-box check 通过，已写入 ${output}`);
