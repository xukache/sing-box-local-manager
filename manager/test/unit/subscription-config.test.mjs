import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configuration, createRedactor } from '../../src/core/config.mjs';
import { composeSubscription, isolateCache, seedSubscriptionCache } from '../../src/subscriptions/config.mjs';
import { parseSubscription } from '../../src/subscriptions/format.mjs';

export function template() {
  return {
    log: { level: 'info' },
    dns: { servers: [{ type: 'udp', tag: 'local', server: '223.5.5.5' }] },
    inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 23456 }],
    experimental: { clash_api: { external_controller: '127.0.0.1:23457' }, cache_file: { enabled: true } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['fixture'], default: 'fixture' }, { type: 'trojan', tag: 'fixture', server: '192.0.2.1', server_port: 443, password: 'fixture-password', tls: { enabled: true } }],
    route: { final: 'select', rules: [{ ip_is_private: true, outbound: 'direct' }] },
  };
}
test('pure configuration metadata preserves old schema without credentials', () => {
  const source = template();
  const value = configuration(source);
  assert.equal(value.metadata.selector, 'select');
  assert.equal(value.metadata.httpPort, 23456);
  assert(!JSON.stringify(value.metadata).includes('fixture-password'));
  for (const invalid of [null, [], {}, { inbounds: 'secret', outbounds: [] }]) assert.throws(() => configuration(invalid));
  assert.equal(createRedactor(source)('https://provider.invalid/subscribe?token=hidden'), 'https://provider.invalid/[REDACTED]');
});
test('composition preserves common routing and rejects missing detour references', async () => {
  const base = template();
  const parsed = await parseSubscription(JSON.stringify(base));
  const result = composeSubscription(base, parsed.outbounds);
  assert.deepEqual(result.dns, base.dns);
  assert.deepEqual(result.inbounds, base.inbounds);
  assert.deepEqual(result.route, base.route);
  assert.equal(configuration(result).metadata.nodes.length, 1);
  assert.throws(() => composeSubscription(base, [{ ...base.outbounds[2], detour: 'missing' }]));
  await assert.rejects(parseSubscription('proxies:\n  - name: unknown\n    type: unsupported'), /暂不支持/);
  await assert.rejects(parseSubscription('{ broken'), /有效/);
  assert.throws(() => composeSubscription(base, [base.outbounds[2], base.outbounds[2]]), /重复/);
});
test('cold subscription cache is seeded from the base cache before start', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'subscription cache seed '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = template();
  const isolated = isolateCache(source, root, 'fixture-id');
  assert.equal(await seedSubscriptionCache(isolated, root, 'fixture-id'), false);
  await writeFile(path.join(root, 'cache.db'), 'base-cache');
  await mkdir(path.dirname(isolated.experimental.cache_file.path), { recursive: true });
  assert.equal(await seedSubscriptionCache(isolated, root, 'fixture-id'), true);
  assert.equal(await readFile(isolated.experimental.cache_file.path, 'utf8'), 'base-cache');
  assert.equal(await seedSubscriptionCache(isolated, root, 'local-original'), false);
});
