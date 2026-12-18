import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { parseSubscription } from '../../src/subscriptions/format.mjs';
import { composeSubscription } from '../../src/subscriptions/config.mjs';
import { prepareClashImport } from '../../src/subscriptions/clash-clean.mjs';
import { rootDirectory, configuration } from '../../src/core/config.mjs';
import { executeFile } from '../../src/core/processes.mjs';
import { SubscriptionStore } from '../../src/subscriptions/store.mjs';
import { Subscriptions } from '../../src/subscriptions/service.mjs';

function baseline() {
  return {
    dns: { servers: [{ type: 'udp', tag: 'subscription-dns-0', server: '127.0.0.1' }], rules: [{ domain: 'blocked.test', action: 'predefined', rcode: 'REFUSED' }, { clash_mode: 'direct', server: 'subscription-dns-0' }, { query_type: ['A', 'AAAA'], server: 'subscription-dns-0' }] },
    inbounds: [{ type: 'mixed', tag: 'in', listen: '127.0.0.1', listen_port: 23456 }],
    experimental: { clash_api: { external_controller: '127.0.0.1:23457' }, cache_file: { enabled: false } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['old'], default: 'old' }, { type: 'trojan', tag: 'old', server: '192.0.2.1', server_port: 443, password: 'fixture' }],
    route: { final: 'select', default_domain_resolver: 'subscription-dns-0', rules: [{ protocol: 'dns', action: 'hijack-dns' }, { clash_mode: 'direct', outbound: 'direct' }, { ip_is_private: true, outbound: 'direct' }, { domain_suffix: 'common.test', outbound: 'direct' }] },
  };
}

function provider() {
  return {
    'mixed-port': 7890,
    'allow-lan': true,
    mode: 'rule',
    dns: { 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16', nameserver: ['https://dns.example.test/dns-query'] },
    proxies: [
      { name: '剩余流量：100 GB', type: 'ss', server: '192.0.2.10', port: 443, cipher: 'aes-128-gcm', password: 'fixture-secret' },
      { name: 'ss-ok', type: 'ss', server: '192.0.2.11', port: 443, cipher: 'aes-128-gcm', password: 'fixture-secret' },
      { name: 'xhttp-node', type: 'vless', server: '192.0.2.12', port: 443, uuid: 'fixture-uuid', network: 'xhttp', tls: true },
      { name: 'vless-ws', type: 'vless', server: '192.0.2.13', port: 443, uuid: 'fixture-uuid', network: 'ws', tls: true, flow: null, 'ws-opts': { path: '/ws' } },
      { name: 'hy2-hop', type: 'hysteria2', server: '192.0.2.14', port: 443, password: 'fixture-secret', ports: '8443-20000', 'hop-interval': 30, up: 100, down: 200 },
      { name: 'trojan-ok', type: 'trojan', server: '192.0.2.15', port: 443, password: 'fixture-secret' },
    ],
    'proxy-groups': [
      { name: '节点选择', type: 'select', proxies: ['剩余流量：100 GB', 'ss-ok', 'xhttp-node', 'vless-ws', 'hy2-hop', 'trojan-ok'] },
      { name: '自动选择', type: 'url-test', url: 'http://127.0.0.1:9/health', interval: 300, proxies: ['ss-ok', 'xhttp-node', 'hy2-hop'] },
      { name: '故障转移', type: 'fallback', url: 'http://127.0.0.1:9/health', interval: 300, proxies: ['ss-ok', 'trojan-ok'] },
      { name: 'xhttp 组', type: 'select', proxies: ['xhttp-node'] },
    ],
    rules: [
      'GEOIP,CN,DIRECT',
      'IP-CIDR,203.0.113.0/24,DIRECT,no-resolve',
      'DOMAIN,drop.test,xhttp-node',
      'DOMAIN-SUFFIX,ok.test,故障转移',
      'MATCH,节点选择',
    ],
  };
}

test('link import sanitizes provider Clash while local file import stays strict', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'clash cleaned import '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(baseline()), {});
  const logs = [];
  const content = stringify(provider());
  const service = new Subscriptions(store, configuration(baseline()), {
    execute: async () => ({}),
    log: (level, text) => logs.push(`${level} ${text}`),
    download: async () => ({ content, userinfo: 'upload=1;download=2;total=10' }),
  });
  await assert.rejects(service.import({ type: 'file', filename: 'provider.yaml', content }), /Clash\.mixed-port/);
  const id = await service.import({ type: 'link', url: 'https://provider.invalid/sub', name: '供应商' });
  assert.equal(store.get(id).nodeCount, 4);
  assert.equal(store.get(id).usage.remaining, 7);
  assert(service.lastImportNotes.length > 0);
  assert(!service.lastImportNotes.join('\n').includes('fixture-secret'));
  assert(!service.lastImportNotes.join('\n').includes('provider.invalid'));
  assert(logs.some(line => line.startsWith('WARN 订阅清洗：')));

  const prepared = prepareClashImport(content);
  assert(!('mixed-port' in prepared.document));
  assert(!('dns' in prepared.document));
  assert.deepEqual(prepared.document.proxies.map(node => node.name), ['ss-ok', 'vless-ws', 'hy2-hop', 'trojan-ok']);
  assert.deepEqual(prepared.document['proxy-groups'], [
    { name: '节点选择', type: 'select', proxies: ['ss-ok', 'vless-ws', 'hy2-hop', 'trojan-ok'] },
    { name: '自动选择', type: 'url-test', url: 'http://127.0.0.1:9/health', interval: 300, proxies: ['ss-ok', 'hy2-hop'] },
    { name: '故障转移', type: 'url-test', url: 'http://127.0.0.1:9/health', interval: 300, proxies: ['ss-ok', 'trojan-ok'] },
  ]);
  assert.deepEqual(prepared.document.rules, ['IP-CIDR,203.0.113.0/24,DIRECT', 'DOMAIN-SUFFIX,ok.test,故障转移']);
});

test('sanitized provider composes into a kernel-checked config with Hysteria2 port hopping', async () => {
  const prepared = prepareClashImport(stringify(provider()));
  const parsed = await parseSubscription(prepared.content);
  const config = composeSubscription(baseline(), parsed);
  const get = tag => config.outbounds.find(item => item.tag === tag);
  assert.deepEqual(get('hy2-hop').server_ports, ['8443:20000']);
  assert.equal(get('hy2-hop').hop_interval, '30s');
  assert.equal(get('hy2-hop').up_mbps, 100);
  assert.equal(get('vless-ws').flow, undefined);
  const primary = get(configuration(config).metadata.selector);
  assert.equal(primary.default, 'ss-ok');
  assert.deepEqual(primary.outbounds, ['ss-ok', 'vless-ws', 'hy2-hop', 'trojan-ok']);
  assert(config.route.rules.some(rule => rule.ip_cidr === '203.0.113.0/24' && rule.outbound === 'direct'));
  assert(!config.route.rules.some(rule => rule.domain === 'drop.test'));
  const dir = await mkdtemp(path.join(tmpdir(), 'clash cleaned check '));
  try {
    const file = path.join(dir, 'config.json');
    await writeFile(file, JSON.stringify(config));
    await executeFile(path.join(rootDirectory, 'sing-box.exe'), ['check', '-c', file], { cwd: dir, timeout: 10000 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Hysteria2 ports map per entry and reject malformed ranges', async () => {
  const source = (ports, hop) => ({ proxies: [{ name: 'hop', type: 'hysteria2', server: '192.0.2.1', port: 443, password: 'fixture', ...(ports === undefined ? {} : { ports }), ...(hop === undefined ? {} : { 'hop-interval': hop }) }] });
  const single = await parseSubscription(JSON.stringify(source(8443)));
  assert.deepEqual(single.outbounds.find(node => node.tag === 'hop').server_ports, ['8443:8443']);
  assert.equal(single.outbounds.find(node => node.tag === 'hop').hop_interval, undefined);
  const multiple = await parseSubscription(JSON.stringify(source('443,8443-9000', 60)));
  assert.deepEqual(multiple.outbounds.find(node => node.tag === 'hop').server_ports, ['443:443', '8443:9000']);
  assert.equal(multiple.outbounds.find(node => node.tag === 'hop').hop_interval, '60s');
  await assert.rejects(parseSubscription(JSON.stringify(source('9000-8443'))), /proxies\[0\]\.ports/);
  await assert.rejects(parseSubscription(JSON.stringify(source('443,'))), /proxies\[0\]\.ports/);
});

test('non-Clash and malformed content is left to the strict parser', async () => {
  assert.equal(prepareClashImport(JSON.stringify({ outbounds: [{ type: 'direct', tag: 'direct' }] })), null);
  assert.equal(prepareClashImport('hello'), null);
  assert.equal(prepareClashImport('proxies: [\n'), null);
  assert.throws(() => prepareClashImport(stringify({ proxies: [{ name: '剩余流量：1 GB', type: 'ss' }] })), /没有可用节点/);
});
