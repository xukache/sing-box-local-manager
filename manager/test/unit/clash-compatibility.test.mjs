import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseSubscription } from '../../src/subscriptions/format.mjs';
import { composeSubscription } from '../../src/subscriptions/config.mjs';
import { rootDirectory, configuration, writeJson } from '../../src/core/config.mjs';
import { executeFile } from '../../src/core/processes.mjs';
import { resolveSelection } from '../../src/core/controller.mjs';
import { SubscriptionStore } from '../../src/subscriptions/store.mjs';
import { Subscriptions } from '../../src/subscriptions/service.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

export function baseline() {
  return {
    dns: { servers: [{ type: 'udp', tag: 'subscription-dns-0', server: '127.0.0.1' }], rules: [{ domain: 'blocked.test', action: 'predefined', rcode: 'REFUSED' }, { clash_mode: 'direct', server: 'subscription-dns-0' }, { query_type: ['A', 'AAAA'], server: 'subscription-dns-0' }] },
    inbounds: [{ type: 'mixed', tag: 'in', listen: '127.0.0.1', listen_port: 23456 }],
    experimental: { clash_api: { external_controller: '127.0.0.1:23457' }, cache_file: { enabled: false } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['old'], default: 'old' }, { type: 'trojan', tag: 'old', server: '192.0.2.1', server_port: 443, password: 'fixture' }],
    route: { final: 'select', default_domain_resolver: 'subscription-dns-0', rules: [{ protocol: 'dns', action: 'hijack-dns' }, { clash_mode: 'direct', outbound: 'direct' }, { ip_is_private: true, outbound: 'direct' }, { domain_suffix: 'common.test', outbound: 'direct' }] },
  };
}
export async function advanced() { return JSON.parse(await readFile(new URL('../fixtures/subscriptions/advanced.json', import.meta.url), 'utf8')); }
async function check(config) {
  const dir = await mkdtemp(path.join(tmpdir(), 'clash advanced check '));
  try {
    const file = path.join(dir, 'config.json');
    await writeFile(file, JSON.stringify(config));
    await executeFile(path.join(rootDirectory, 'sing-box.exe'), ['check', '-c', file], { cwd: dir, timeout: 10000 });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('advanced field mappings, group order, reference collisions and real 1.14 check', async () => {
  const source = await advanced();
  const base = baseline();
  const before = JSON.stringify(base);
  const parsed = await parseSubscription(JSON.stringify(source));
  const config = composeSubscription(base, parsed);
  const get = tag => config.outbounds.find(item => item.tag === tag);
  assert.deepEqual(get('select').outbounds, ['nested', 'auto', 'subscription:direct', 'direct']);
  assert.equal(get('select').default, 'nested');
  assert.deepEqual(get('nested').outbounds, ['grpc', 'tls-ws']);
  assert.equal(get('nested').default, 'tls-ws');
  assert.deepEqual(get('auto'), { type: 'urltest', tag: 'auto', outbounds: ['hy2', 'anytls'], url: 'http://127.0.0.1:9/health', interval: '600s', tolerance: 75 });
  assert.deepEqual(get('tls-ws').tls, { enabled: true, server_name: 'ws.example.test', insecure: false, alpn: ['http/1.1'], utls: { enabled: true, fingerprint: 'chrome' } });
  assert.deepEqual(get('tls-ws').transport, { type: 'ws', path: '/socket', headers: { Host: 'ws.example.test' }, max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol' });
  assert.equal(get('tls-ws').tcp_fast_open, true);
  assert.deepEqual(get('grpc').transport, { type: 'grpc', service_name: 'fixture-service' });
  assert.equal(get('grpc').packet_encoding, 'xudp');
  assert.deepEqual(get('reality').tls.reality, { enabled: true, public_key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', short_id: 'aabbccdd' });
  assert.equal(get('reality').flow, 'xtls-rprx-vision');
  assert.equal(get('ss-obfs').plugin, 'obfs-local');
  assert.equal(get('ss-obfs').plugin_opts, 'obfs=http;obfs-host=obfs.example.test');
  assert.equal(get('ss-v2ray').plugin_opts, 'mode=websocket;host=plugin.example.test;path=/ws;tls;mux=0');
  assert.deepEqual(get('hy2').obfs, { type: 'salamander', password: 'fixture-salamander' });
  assert.equal(get('hy2').up_mbps, 100); assert.equal(get('hy2').down_mbps, 200);
  assert.equal(get('anytls').idle_session_timeout, '60s'); assert.equal(get('anytls').idle_session_check_interval, '30s'); assert.equal(get('anytls').min_idle_session, 2);
  assert.equal(config.route.rules[3].domain, 'exact.example.test');
  assert.equal(config.route.rules.find(rule => rule.port === 8443).outbound, 'subscription:direct');
  assert.equal(config.route.rules.find(rule => rule.process_name).action, 'reject');
  assert.equal(config.route.rules.at(-2).outbound, 'select');
  assert.equal(config.route.rules.at(-1).domain_suffix, 'common.test');
  assert.equal(config.dns.servers[1].tag, 'subscription:subscription-dns-0');
  assert.equal(config.dns.servers[2].domain_resolver, 'subscription:subscription-dns-0');
  assert.equal(config.dns.servers[2].detour, 'select');
  assert.equal(config.dns.servers.at(-1).detour, 'subscription:direct');
  assert(config.dns.rules.some(rule => rule.domain === 'exact.example.test'));
  assert.equal(config.dns.rules.find(rule => rule.domain_regex).domain_regex, '^[^.]+\\.wild\\.example\\.test$');
  assert(config.dns.rules.some(rule => rule.domain === 'suffix.example.test'));
  assert(config.dns.rules.some(rule => rule.domain_suffix === '.suffix.example.test'));
  assert.equal(config.dns.rules.at(-1).server, config.dns.final);
  assert.equal(config.dns.strategy, 'ipv4_only');
  assert.equal(configuration(config).metadata.selector, 'select');
  assert.equal(JSON.stringify(base), before);
  await check(config);
});

test('nested selections resolve through selectors and urltests with cycle guards', async () => {
  const config = composeSubscription(baseline(), await parseSubscription(JSON.stringify(await advanced())));
  assert.deepEqual(resolveSelection('nested', config.outbounds, {}), { leaf: 'tls-ws', automatic: false });
  assert.deepEqual(resolveSelection('nested', config.outbounds, { nested: { now: 'grpc' } }), { leaf: 'grpc', automatic: false });
  assert.deepEqual(resolveSelection('auto', config.outbounds, { auto: { now: 'anytls' } }), { leaf: 'anytls', automatic: true });
  assert.equal(resolveSelection('missing', config.outbounds).leaf, null);
  assert.equal(resolveSelection('nested', config.outbounds, { nested: { now: 'missing' } }).leaf, null);
  assert.equal(resolveSelection('cycle', [{ type: 'selector', tag: 'cycle', outbounds: ['cycle'] }]).leaf, null);
});

test('additional admitted variants preserve values and pass the real kernel check', async () => {
  const variants = [
    ['obfs TLS and multiplexed unencrypted plugin WS', source => {
      source.proxies[3]['plugin-opts'].mode = 'tls';
      source.proxies[4]['plugin-opts'].tls = false; source.proxies[4]['plugin-opts'].mux = true;
      return config => { assert.equal(config.outbounds.find(node => node.tag === 'ss-obfs').plugin_opts, 'obfs=tls;obfs-host=obfs.example.test'); assert.equal(config.outbounds.find(node => node.tag === 'ss-v2ray').plugin_opts, 'mode=websocket;host=plugin.example.test;path=/ws;mux=1'); };
    }],
    ['plain VLESS, packetaddr, no TCP fast open and IPv6 DNS', source => {
      source.proxies[1].tls = false; delete source.proxies[1].servername; delete source.proxies[1].network; delete source.proxies[1]['grpc-opts']; source.proxies[1]['packet-encoding'] = 'packetaddr';
      source.proxies[0].tfo = false; source.dns.ipv6 = true;
      return config => { const node = config.outbounds.find(node => node.tag === 'grpc'); assert.equal(node.tls, undefined); assert.equal(node.transport, undefined); assert.equal(node.packet_encoding, 'packetaddr'); assert.equal(config.outbounds.find(node => node.tag === 'tls-ws').tcp_fast_open, false); assert.equal(config.dns.strategy, 'prefer_ipv4'); };
    }],
    ['group-name collision and DNS literal IPv6 endpoint', source => {
      source.dns.nameserver = ['udp://[2001:db8::53]:5353#DIRECT'];
      source.dns['nameserver-policy']['custom.test'] = 'https://192.0.2.53:8443/custom#auto';
      return config => { const server = config.dns.servers.find(server => server.server === '2001:db8::53'); assert.equal(server.server_port, 5353); assert.equal(server.detour, undefined); assert.equal(config.dns.servers.at(-1).path, '/custom'); assert.equal(config.dns.servers.at(-1).detour, 'auto'); };
    }],
    ['url-test-only groups remain reachable', source => {
      source['proxy-groups'] = [source['proxy-groups'][2]]; source.rules = ['MATCH,auto']; delete source.dns;
      return config => { const primary = config.outbounds.find(node => node.tag === 'select'); assert.equal(primary.default, 'auto'); assert.equal(primary.outbounds[0], 'auto'); assert.equal(config.route.rules.at(-2).outbound, 'auto'); };
    }],
  ];
  for (const [name, mutate] of variants) {
    const source = await advanced(); const verify = mutate(source);
    const config = composeSubscription(baseline(), await parseSubscription(JSON.stringify(source)));
    verify(config); await check(config);
  }
  await writeJson(path.join(rootDirectory, 'docs', 'evidence', 'clash-compatibility', 'field-checks.json'), {
    verifiedAt: new Date().toISOString(), kernel: '1.14.0', primaryFixture: 'manager/test/fixtures/subscriptions/advanced.json',
    variants: variants.map(([name]) => ({ name, assertions: 'passed', kernelCheck: 'passed' })),
  });
});

test('nested choice API reads back and rolls back failed saves without changing the primary choice', async t => {
  const { controller } = await subscriptionHarness(t);
  const id = await controller.subscriptions.import({ type: 'file', filename: 'advanced.json', content: JSON.stringify(await advanced()) });
  await controller.activate(id);
  const primary = controller.store.get().selection;
  await controller.select('grpc', 'nested');
  assert.equal(controller.store.get().selection, primary);
  assert.equal((await controller.state()).groupSelections.nested, 'grpc');
  const choices = {};
  let wrongReadback = false;
  controller.clash = async (route, method = 'GET', body) => {
    if (route === '/version') return { version: 'fixture' };
    if (route === '/configs') return { mode: 'rule' };
    if (route === '/proxies') return { proxies: Object.fromEntries(controller.config.source.outbounds.filter(item => item.outbounds).map(item => [item.tag, { now: choices[item.tag] ?? item.default ?? item.outbounds[0] }])) };
    const tag = decodeURIComponent(route.slice('/proxies/'.length));
    if (method === 'PUT') { choices[tag] = body.name; return {}; }
    if (wrongReadback) { wrongReadback = false; return { now: 'invalid' }; }
    return { now: choices[tag] ?? controller.config.source.outbounds.find(item => item.tag === tag)?.default };
  };
  await controller.start();
  assert.equal(choices.nested, 'grpc');
  const saved = await readFile(controller.store.file, 'utf8');
  const write = controller.store.write;
  controller.store.write = async () => { throw new Error('fixture save denied'); };
  await assert.rejects(controller.select('tls-ws', 'nested'), /save denied/);
  assert.equal(choices.nested, 'grpc');
  assert.equal(controller.store.get().selection, primary);
  assert.equal(await readFile(controller.store.file, 'utf8'), saved);
  controller.store.write = write;
  await assert.rejects(controller.select('missing', 'nested'), /不属于/);
  await assert.rejects(controller.select('hy2', 'auto'), /不属于/);
  const clash = controller.clash;
  controller.clash = async (route, method, body) => { const result = await clash(route, method, body); if (method === 'PUT' && body.name === 'tls-ws') wrongReadback = true; return result; };
  await assert.rejects(controller.select('tls-ws', 'nested'), /读回/);
  assert.equal(choices.nested, 'grpc');
});

test('composition rejects ambiguous terminal common routing and retains immutable baseline DNS without overrides', async () => {
  const base = baseline();
  const source = await advanced();
  base.route.rules.push({ outbound: 'direct' });
  const parsed = await parseSubscription(JSON.stringify(source));
  assert.throws(() => composeSubscription(base, parsed), /无条件/);
  delete source.rules; delete source.dns;
  const config = composeSubscription(base, await parseSubscription(JSON.stringify(source)));
  assert.deepEqual(config.route, base.route);
  assert.deepEqual(config.dns, base.dns);
});

test('unknown options, unsupported semantics and broken references reject before saving', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'clash rejected import '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await new SubscriptionStore(root).init(configuration(baseline()), {});
  const service = new Subscriptions(store, configuration(baseline()), { execute: async () => ({}) });
  const state = await readFile(store.file, 'utf8');
  const cases = [
    [s => { s.proxies[0]['ws-opts'].unknown = 'fixture-secret'; }, 'proxies[0].ws-opts.unknown'],
    [s => { s.proxies[0].fingerprint = 'fixture-secret'; }, 'proxies[0].fingerprint'],
    [s => { s.proxies[3]['plugin-opts'].mode = 'unknown'; }, 'proxies[3].plugin-opts.mode'],
    [s => { s.proxies[4]['plugin-opts']['skip-cert-verify'] = true; }, 'proxies[4].plugin-opts.skip-cert-verify'],
    [s => { s['proxy-groups'][0].type = 'fallback'; }, 'proxy-groups[0].type'],
    [s => { s['proxy-groups'][0].lazy = true; }, 'proxy-groups[0].lazy'],
    [s => { s['proxy-groups'][0].proxies = ['REJECT']; }, 'proxy-groups[0].proxies'],
    [s => { s['proxy-groups'][0].proxies = ['missing']; s['proxy-groups'][0].default = 'missing'; }, '不存在'],
    [s => { s['proxy-groups'][1].proxies = ['select']; s['proxy-groups'][1].default = 'select'; }, '循环'],
    [s => { s.rules[0] = 'GEOIP,CN,DIRECT'; }, 'rules[0].GEOIP'],
    [s => { s.rules[0] = 'IP-CIDR,203.0.113.0/24,DIRECT,no-resolve'; }, 'rules[0].no-resolve'],
    [s => { s.rules[0] = 'DOMAIN,a.test,missing'; }, 'rules[0].target'],
    [s => { s.dns.fallback = ['8.8.8.8']; }, 'dns.fallback'],
    [s => { s.dns['respect-rules'] = true; }, 'dns.respect-rules'],
    [s => { s.dns.nameserver = ['1.1.1.1', '8.8.8.8']; }, 'dns.nameserver.resolver-pool'],
    [s => { s.dns.nameserver = ['https://dns.test/#missing']; }, 'dns.nameserver.outbound'],
    [s => { s['proxy-providers'] = {}; }, 'Clash.proxy-providers'],
  ];
  for (const [mutate, expected] of cases) {
    const source = await advanced(); mutate(source);
    await assert.rejects(service.import({ type: 'file', filename: 'bad.yaml', content: JSON.stringify(source) }), error => error.message.includes(expected) && !error.message.includes('fixture-secret'));
    assert.equal(await readFile(store.file, 'utf8'), state);
    assert.equal(store.data.items.length, 1);
  }
});
