import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { rootDirectory } from '../../src/core/config.mjs';
import { executeFile } from '../../src/core/processes.mjs';
import { stringify } from 'yaml';

const fixtures = JSON.parse(await readFile(new URL('../fixtures/subscriptions/protocols.json', import.meta.url), 'utf8'));
const hash = async () => createHash('sha256').update(await readFile(path.join(rootDirectory, 'config.json'))).digest('hex');
const before = await hash();
const directory = await mkdtemp(path.join(tmpdir(), 'singbox 格式 试验 '));
const results = [];
try {
  const template = { log: { disabled: true }, inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 23456 }], outbounds: [{ type: 'direct', tag: 'direct' }], route: { final: 'direct' } };
  const templatePath = path.join(directory, 'template.json');
  await writeFile(templatePath, JSON.stringify(template));
  for (const fixture of fixtures) {
    const input = path.join(directory, `${fixture.type}.yaml`);
    const output = path.join(directory, `${fixture.type}.json`);
    await writeFile(input, stringify({ proxies: [fixture], 'proxy-groups': [{ name: 'select', type: 'select', proxies: [fixture.name] }] }));
    const row = { protocol: fixture.type, converted: false, preserved: false, checked: false };
    try {
      await executeFile(path.join(rootDirectory, 'local', 'tools', 'clash2singbox-windows-386.exe'), ['-ignore=false', '-i', input, '-o', output, '-template', templatePath], { cwd: directory });
      row.converted = true;
      const value = JSON.parse(await readFile(output, 'utf8'));
      const node = value.outbounds?.find(item => item.tag === fixture.name);
      row.preserved = Boolean(node && node.server === fixture.server && node.server_port === fixture.port && (fixture.uuid ? node.uuid === fixture.uuid : node.password === fixture.password));
      row.types = value.outbounds?.map(item => item.type) ?? [];
      try {
        await executeFile(path.join(rootDirectory, 'sing-box.exe'), ['check', '-c', output], { cwd: directory });
        row.checked = true;
      } catch (error) { row.checkFailure = String(error.stderr || error.stdout || error.message).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(0, 800); }
    } catch (error) { row.conversionFailure = String(error.stderr || error.stdout || error.message).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(0, 800); }
    results.push(row);
  }
  assert.equal(await hash(), before, 'Root configuration must remain unchanged.');
  assert.equal(results.length, 6);
  const unsupported = results.at(-1);
  assert.equal(unsupported.preserved, false);
  const report = { testedAt: new Date().toISOString(), rootConfigUnchanged: true, temporaryPathIncludesSpacesAndUnicode: true, results };
  await writeFile(new URL('../../../docs/plans/multi-subscription-format-probe.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  for (const row of results) console.log(`${row.protocol}: converted=${row.converted}, credentials-preserved=${row.preserved}, sing-box-check=${row.checked}`);
} finally { await rm(directory, { recursive: true, force: true }); }
