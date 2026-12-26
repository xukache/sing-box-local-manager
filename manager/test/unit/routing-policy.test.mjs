import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rootDirectory, runtimeConfig } from '../../src/core/config.mjs';
import { createDefaultPolicy, normalizePolicy, isInfoNode, nodeKeyOf } from '../../src/routing/policy.mjs';
import { composePolicyConfig, testRouteMatch, groupOutboundTag, SPEEDTEST_GROUP_TAG } from '../../src/routing/composer.mjs';
import { GroupScheduler, regionOfNode, SAME_REGION_MAX_DELAY_MS } from '../../src/routing/scheduler.mjs';
import { executeFile } from '../../src/core/processes.mjs';
import { makeServer } from '../../src/server.mjs';
import { subscriptionHarness } from '../fixtures/subscription-harness.mjs';

function sampleBase() {
  return {
    dns: {
      servers: [
        { type: 'https', tag: 'remote', server: '8.8.8.8', detour: 'select' },
        { type: 'https', tag: 'local', server: '223.5.5.5' },
      ],
      rules: [{ rule_set: 'geosite-cn', server: 'local' }],
      final: 'remote',
      strategy: 'prefer_ipv4',
    },
    experimental: {
      cache_file: { enabled: false },
      clash_api: { external_controller: '127.0.0.1:19090', secret: '' },
    },
    inbounds: [
      { type: 'socks', tag: 'socks-in', listen: '127.0.0.1', listen_port: 12333, users: [] },
      { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 12334, set_system_proxy: false, users: [] },
    ],
    outbounds: [
      { type: 'direct', tag: 'direct' },
      { type: 'selector', tag: 'select', outbounds: ['base-node'], default: 'base-node' },
      { type: 'trojan', tag: 'base-node', server: '192.0.2.1', server_port: 443, password: 'pw' },
    ],
    route: {
      auto_detect_interface: true,
      default_domain_resolver: { server: 'local', strategy: 'prefer_ipv4' },
      final: 'select',
      rule_set: [
        { type: 'remote', tag: 'geosite-cn', format: 'binary', url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs', download_detour: 'select' },
        { type: 'remote', tag: 'geoip-cn', format: 'binary', url: 'https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs', download_detour: 'select' },
      ],
      rules: [],
    },
  };
}

function makeSubConfig(nodes) {
  return {
    source: {
      outbounds: [
        { type: 'direct', tag: 'direct' },
        ...nodes.map((tag, idx) => ({
          type: 'trojan',
          tag,
          server: `192.0.2.${idx + 10}`,
          server_port: 443,
          password: `pass-${idx}`,
          tls: { enabled: true, server_name: 'example.com', insecure: true },
        })),
      ],
    },
  };
}

test('a fresh manager starts without custom rules or system bypass entries', async t => {
  const { controller } = await subscriptionHarness(t);
  const state = await controller.state();
  assert.equal(state.policy.enabled, false);
  assert.deepEqual(state.policy.rules, []);
  assert.deepEqual(state.bypassDomains, []);
  assert.deepEqual(state.policy.enabledSubscriptionIds, ['local-original']);
  assert.deepEqual(createDefaultPolicy().rules, []);
});

test('policy validation normalizes rules, detects nested cycles and identifies info pseudo-nodes', () => {
  assert.equal(isInfoNode('剩余流量：42 GB'), true);
  assert.equal(isInfoNode('示例机场官网:portal.example.com'), true);
  assert.equal(isInfoNode('新加坡 · 测试线路 R'), false);

  const policy = createDefaultPolicy(['sub-a', 'sub-b']);
  policy.rules = [
    { id: 'r1', type: 'domain_suffix', value: '*.Example.COM', target: 'ai-group', note: 'test' },
    { id: 'r2', type: 'ip_cidr', value: '1.1.1.1', target: 'default-proxy' },
  ];
  const normalized = normalizePolicy(policy, ['sub-a', 'sub-b']);
  assert.equal(normalized.rules[0].value, 'example.com');
  assert.equal(normalized.rules[1].value, '1.1.1.1/32');
  assert.equal(normalized.groups[0].intervalMinutes, 30);

  // Cycle detection between groups
  const cyclic = structuredClone(policy);
  cyclic.groups[0].manualInclude = ['group:ai-group'];
  cyclic.groups[1].manualInclude = ['group:default-proxy'];
  assert.throws(() => normalizePolicy(cyclic, ['sub-a', 'sub-b']), /循环嵌套/);
});

test('cross-subscription composer builds whitelist & blacklist configs that pass real sing-box 1.14 check', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sb-policy-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const subs = [
    { id: 'sub-a', name: '主力订阅', usage: { status: 'known', exhausted: false } },
    { id: 'sub-b', name: '备用订阅', usage: { status: 'known', exhausted: false } },
  ];
  const configs = new Map([
    ['sub-a', makeSubConfig(['剩余流量：10 GB', '香港-01', '台湾-01', '新加坡-01'])],
    ['sub-b', makeSubConfig(['官网:test.com', '日本-01', 'Taiwan-01', '香港-01'])],
  ]);

  const policy = createDefaultPolicy(['sub-a', 'sub-b']);
  policy.rules = [
    { id: 'r-direct', enabled: true, type: 'domain_suffix', value: 'direct.example', target: 'direct', note: '直连' },
    { id: 'r-proxy', enabled: true, type: 'domain_suffix', value: 'special.dev', target: 'ai-group', note: 'AI' },
    { id: 'r-block', enabled: true, type: 'domain', value: 'ads.example.com', target: 'reject' },
  ];

  // Whitelist mode (default direct, zero remote rule_sets, local final DNS)
  const whitelist = composePolicyConfig(sampleBase(), policy, subs, configs);
  assert.equal(whitelist.source.route.final, 'direct');
  assert.equal(whitelist.source.route.rule_set, undefined);
  assert.equal(whitelist.source.dns.final, 'local');
  // Info nodes and 香港/台湾 excluded from custom groups
  const defaultMembers = whitelist.resolvedGroups.get('default-proxy');
  assert.equal(defaultMembers.some(m => m.label.includes('剩余流量') || m.label.includes('官网')), false);
  assert.equal(defaultMembers.some(m => /香港|台湾|HongKong|Taiwan/i.test(m.label)), false);
  // AI group excludes 香港/台湾 and includes 新加坡 + 日本 across BOTH subscriptions!
  const aiMembers = whitelist.resolvedGroups.get('ai-group');
  assert.equal(aiMembers.length, 2);
  assert.ok(aiMembers.some(m => m.subscriptionId === 'sub-a' && m.label === '新加坡-01'));
  assert.ok(aiMembers.some(m => m.subscriptionId === 'sub-b' && m.label === '日本-01'));
  // Speedtest selector present but hidden from metadata.groups
  assert.ok(whitelist.source.outbounds.some(o => o.tag === SPEEDTEST_GROUP_TAG));
  assert.equal(whitelist.metadata.groups.some(g => g.name === SPEEDTEST_GROUP_TAG), false);

  const wlRuntime = runtimeConfig(whitelist.source, rootDirectory, 'test-secret', { subscriptionPort: 12335, speedtestPort: 12336 });
  const wlFile = path.join(dir, 'whitelist.json');
  await writeFile(wlFile, JSON.stringify(wlRuntime, null, 2));
  await executeFile(path.join(rootDirectory, 'sing-box.exe'), ['check', '-c', wlFile], { cwd: rootDirectory, timeout: 20000 });

  // Blacklist mode (proxy fallback with geosite-cn / geoip-cn)
  const blPolicy = { ...structuredClone(policy), defaultPolicy: 'proxy' };
  const blacklist = composePolicyConfig(sampleBase(), blPolicy, subs, configs);
  assert.equal(blacklist.source.route.final, 'select');
  assert.equal(blacklist.source.dns.final, 'remote');
  assert.equal(blacklist.source.route.rule_set.length, 2);
  const blFile = path.join(dir, 'blacklist.json');
  await writeFile(blFile, JSON.stringify(runtimeConfig(blacklist.source, rootDirectory, 'test-secret', { subscriptionPort: 12335, speedtestPort: 12336 }), null, 2));
  await executeFile(path.join(rootDirectory, 'sing-box.exe'), ['check', '-c', blFile], { cwd: rootDirectory, timeout: 20000 });
});

test('route match tester evaluates private IP, bypass, custom rules, presets and fallback in exact priority order', () => {
  const policy = createDefaultPolicy(['sub-a']);
  policy.presets.find(p => p.id === 'telegram').enabled = true;
  policy.rules = [
    { id: 'r1', enabled: true, type: 'domain', value: 'api.openai.com', target: 'direct', note: '特例直连' },
    { id: 'r2', enabled: true, type: 'domain_keyword', value: 'mycorp-vpn', target: 'default-proxy' },
  ];
  const bypass = ['*.corp.example.com', '10.10.0.1'];

  assert.equal(testRouteMatch('127.0.0.1', policy, bypass).action, 'direct');
  assert.equal(testRouteMatch('portal.corp.example.com', policy, bypass).action, 'bypass');
  // Custom rule overrides AI preset
  const customHit = testRouteMatch('https://api.openai.com/v1/chat', policy, bypass);
  assert.equal(customHit.action, 'direct');
  assert.equal(customHit.source, 'custom');
  // Preset hits AI group
  const aiHit = testRouteMatch('claude.ai', policy, bypass);
  assert.equal(aiHit.action, 'proxy');
  assert.equal(aiHit.target, 'ai-group');
  assert.equal(aiHit.presetId, 'ai');
  // Antigravity CLI backend domains hit AI group instead of falling through to Google/default-proxy
  for (const host of ['daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com', 'aicode.googleapis.com', 'antigravity-cli-auto-updater-974169037036.us-central1.run.app']) {
    const agHit = testRouteMatch(host, policy, bypass);
    assert.equal(agHit.action, 'proxy');
    assert.equal(agHit.target, 'ai-group');
    assert.equal(agHit.presetId, 'ai');
  }
  // Telegram IP CIDR preset
  const tgIp = testRouteMatch('149.154.167.50', policy, bypass);
  assert.equal(tgIp.action, 'proxy');
  assert.equal(tgIp.presetId, 'telegram');
  // Unmatched domestic site defaults to direct in whitelist mode
  const cnHit = testRouteMatch('direct.example', policy, bypass);
  assert.equal(cnHit.action, 'direct');
  assert.equal(cnHit.source, 'fallback');
});

test('GroupScheduler handles urltest tolerance, fallback failover, exhausted subscription avoidance, bandwidth test and notifications', async () => {
  const policy = createDefaultPolicy(['sub-a', 'sub-b']);
  policy.groups.push({
    id: 'fb-group',
    name: '故障转移组',
    strategy: 'fallback',
    subscriptionIds: [],
    include: '',
    exclude: '',
    manualInclude: [],
    manualExclude: [],
    order: [nodeKeyOf('sub-a', 'A1'), nodeKeyOf('sub-b', 'B1')],
    intervalMinutes: 30,
    toleranceMs: 50,
    timeoutMs: 5000,
    testUrl: 'https://www.gstatic.com/generate_204',
    bandwidthTest: { enabled: false, intervalMinutes: 120, bytes: 1572864 },
    selected: null,
  });

  const subs = [
    { id: 'sub-a', name: '主力订阅', usage: { status: 'known', exhausted: false } },
    { id: 'sub-b', name: '备用订阅', usage: { status: 'known', exhausted: false } },
  ];
  const configs = new Map([
    ['sub-a', makeSubConfig(['A1'])],
    ['sub-b', makeSubConfig(['B1'])],
  ]);
  const composed = composePolicyConfig(sampleBase(), policy, subs, configs);
  const tagA = composed.pool.byKey.get(nodeKeyOf('sub-a', 'A1')).outboundTag;
  const tagB = composed.pool.byKey.get(nodeKeyOf('sub-b', 'B1')).outboundTag;

  const groupNow = {
    select: tagA,
    [groupOutboundTag('fb-group', 'default-proxy')]: tagA,
    [SPEEDTEST_GROUP_TAG]: tagA,
  };
  let delays = { [tagA]: 100, [tagB]: 70 }; // diff 30ms < 50ms tolerance
  const notifications = [];

  const scheduler = new GroupScheduler({
    getPolicy: () => policy,
    getResolvedGroups: () => composed.resolvedGroups,
    getPool: () => composed.pool,
    getMeasurements: () => new Map(),
    getSpeedtestPort: () => 12336,
    clash: async (route, method = 'GET', body) => {
      if (route.includes('/delay?')) {
        const tag = decodeURIComponent(route.split('/')[2]);
        const value = delays[tag];
        if (!value) throw new Error('timeout');
        return { delay: value };
      }
      const tag = decodeURIComponent(route.split('/')[2]);
      if (method === 'PUT') { groupNow[tag] = body.name; return {}; }
      return { now: groupNow[tag] };
    },
    measureDownload: async () => ({ mbps: groupNow[SPEEDTEST_GROUP_TAG] === tagB ? 18.5 : 0.05, bytes: 1572864, elapsedMs: 300 }),
    onNotify: (title, body) => notifications.push({ title, body }),
    onLog: () => {},
    onGroupSelected: async () => {},
  });
  scheduler.running = true;

  // 1. Within tolerance (30ms < 50ms): should NOT switch
  const r1 = await scheduler.checkGroup('default-proxy');
  assert.equal(r1.switched, false);
  assert.equal(groupNow.select, tagA);
  assert.equal(notifications.length, 0);

  // 2. Beyond tolerance (100ms vs 40ms -> 60ms >= 50ms): SHOULD switch + notify
  delays = { [tagA]: 100, [tagB]: 40 };
  const r2 = await scheduler.checkGroup('default-proxy');
  assert.equal(r2.switched, true);
  assert.equal(groupNow.select, tagB);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /默认代理/);

  // 3. Fallback stays on primary A1 while reachable, fails over to B1 when A1 times out
  delays = { [tagA]: 120, [tagB]: 40 };
  const fb1 = await scheduler.checkGroup('fb-group');
  assert.equal(fb1.switched, false);
  assert.equal(groupNow['group:fb-group'], tagA);

  delays = { [tagA]: 0, [tagB]: 80 };
  const fb2 = await scheduler.checkGroup('fb-group');
  assert.equal(fb2.switched, true);
  assert.equal(groupNow['group:fb-group'], tagB);
  assert.equal(notifications.length, 2);

  // 4. Exhausted subscription avoidance: mark sub-b exhausted while A1 is alive -> switches default-proxy from B1 to A1
  for (const m of composed.resolvedGroups.get('default-proxy')) {
    if (m.subscriptionId === 'sub-b') m.exhausted = true;
  }
  delays = { [tagA]: 90, [tagB]: 30 };
  const r3 = await scheduler.checkGroup('default-proxy');
  assert.equal(r3.switched, true);
  assert.equal(groupNow.select, tagA);
  assert.match(r3.reason, /耗尽/);

  // 5. Real download bandwidth test via isolated speedtest-probe switches off dead/throttled A1 (0.05 MB/s) to fast B1 (18.5 MB/s)
  for (const m of composed.resolvedGroups.get('default-proxy')) m.exhausted = false;
  const bwResults = await scheduler.runBandwidthTest({ groupId: 'default-proxy', trigger: 'manual' });
  assert.equal(bwResults.length, 2);
  assert.equal(groupNow.select, tagB);
  scheduler.stop();
});

test('GroupScheduler prefers same-region nodes and only crosses regions when unreachable or > 300ms', async () => {
  assert.equal(SAME_REGION_MAX_DELAY_MS, 300);
  // Region normalization across flags, Chinese and English naming
  assert.equal(regionOfNode('🇸🇬 新加坡 · 测试线路 A'), 'SG');
  assert.equal(regionOfNode('新加坡 · 测试线路 B'), 'SG');
  assert.equal(regionOfNode('🇸🇬 Singapore · Test C'), 'SG');
  assert.equal(regionOfNode('🇬🇧 英国 · 测试线路 A'), 'GB');
  assert.equal(regionOfNode('🇬🇧 United Kingdom · Test B'), 'GB');
  assert.equal(regionOfNode('英国 · 测试线路 C'), 'GB');
  assert.equal(regionOfNode('🇮🇩 印度尼西亚 · 测试线路 A'), 'ID');
  assert.equal(regionOfNode('印度尼西亚 · 测试线路 B'), 'ID');
  assert.equal(regionOfNode('🇮🇳 印度 · 测试线路 A'), 'IN');
  assert.equal(regionOfNode('🇺🇸 United States · Test A'), 'US');
  assert.equal(regionOfNode('🇷🇺 Russia · Test A'), 'RU');
  assert.equal(regionOfNode('A1'), null);

  const policy = createDefaultPolicy(['sub-a', 'sub-b']);
  const subs = [
    { id: 'sub-a', name: '主力订阅', usage: { status: 'known', exhausted: false } },
    { id: 'sub-b', name: '备用订阅', usage: { status: 'known', exhausted: false } },
  ];
  const configs = new Map([
    ['sub-a', makeSubConfig(['🇸🇬 新加坡 · 测试线路 A', '🇯🇵 日本 · 测试线路 A'])],
    ['sub-b', makeSubConfig(['新加坡 · 测试线路 B'])],
  ]);
  const composed = composePolicyConfig(sampleBase(), policy, subs, configs);
  const tagSg1 = composed.pool.byKey.get(nodeKeyOf('sub-a', '🇸🇬 新加坡 · 测试线路 A')).outboundTag;
  const tagSg2 = composed.pool.byKey.get(nodeKeyOf('sub-b', '新加坡 · 测试线路 B')).outboundTag;
  const tagJp1 = composed.pool.byKey.get(nodeKeyOf('sub-a', '🇯🇵 日本 · 测试线路 A')).outboundTag;

  const groupNow = {
    select: tagSg1,
    [groupOutboundTag('ai-group', 'default-proxy')]: tagSg1,
    [SPEEDTEST_GROUP_TAG]: tagSg1,
  };
  let delays = {};
  let speeds = {};

  const scheduler = new GroupScheduler({
    getPolicy: () => policy,
    getResolvedGroups: () => composed.resolvedGroups,
    getPool: () => composed.pool,
    getMeasurements: () => new Map(),
    getSpeedtestPort: () => 12336,
    clash: async (route, method = 'GET', body) => {
      if (route.includes('/delay?')) {
        const tag = decodeURIComponent(route.split('/')[2]);
        const value = delays[tag];
        if (!value) throw new Error('timeout');
        return { delay: value };
      }
      const tag = decodeURIComponent(route.split('/')[2]);
      if (method === 'PUT') { groupNow[tag] = body.name; return {}; }
      return { now: groupNow[tag] };
    },
    measureDownload: async () => ({ mbps: speeds[groupNow[SPEEDTEST_GROUP_TAG]] ?? 0, bytes: 1572864, elapsedMs: 300 }),
    onNotify: () => {},
    onLog: () => {},
    onGroupSelected: async () => {},
  });
  scheduler.running = true;

  // 1. Current SG (180ms <= 300ms) stays put even when JP (40ms) is much faster
  delays = { [tagSg1]: 180, [tagSg2]: 160, [tagJp1]: 40 };
  const s1 = await scheduler.checkGroup('ai-group');
  assert.equal(s1.switched, false);
  assert.equal(groupNow[groupOutboundTag('ai-group', 'default-proxy')], tagSg1);

  // 2. Same-region SG2 (110ms) beats SG1 (180ms) by >= 50ms -> switches to SG2, NOT faster JP (40ms)
  delays = { [tagSg1]: 180, [tagSg2]: 110, [tagJp1]: 40 };
  const s2 = await scheduler.checkGroup('ai-group');
  assert.equal(s2.switched, true);
  assert.equal(s2.to, tagSg2);
  assert.match(s2.reason, /同地区\(SG\)/);

  // 3. Current SG2 unreachable, SG1 healthy at 250ms (<= 300ms) -> stays in SG (SG1), NOT JP (50ms)
  delays = { [tagSg1]: 250, [tagSg2]: 0, [tagJp1]: 50 };
  const s3 = await scheduler.checkGroup('ai-group');
  assert.equal(s3.switched, true);
  assert.equal(s3.to, tagSg1);
  assert.match(s3.reason, /同地区\(SG\)/);

  // 4. Current SG1 slow (360ms > 300ms), SG2 healthy at 220ms (<= 300ms) -> switches to SG2, NOT JP (50ms)
  delays = { [tagSg1]: 360, [tagSg2]: 220, [tagJp1]: 50 };
  const s4 = await scheduler.checkGroup('ai-group');
  assert.equal(s4.switched, true);
  assert.equal(s4.to, tagSg2);
  assert.match(s4.reason, /同地区\(SG\)/);

  // 5. Current SG2 slow (350ms > 300ms) and other SG1 also > 300ms (340ms) -> switches to JP (60ms)
  delays = { [tagSg1]: 340, [tagSg2]: 350, [tagJp1]: 60 };
  const s5 = await scheduler.checkGroup('ai-group');
  assert.equal(s5.switched, true);
  assert.equal(s5.to, tagJp1);
  assert.match(s5.reason, /其他地区/);

  // 6. Current JP unreachable and no other JP exists -> switches to fastest SG (200ms)
  delays = { [tagSg1]: 200, [tagSg2]: 280, [tagJp1]: 0 };
  const s6 = await scheduler.checkGroup('ai-group');
  assert.equal(s6.switched, true);
  assert.equal(s6.to, tagSg1);
  assert.match(s6.reason, /同地区\(JP\)无可用节点/);

  // 7. Exhausted subscription avoidance prefers same-region healthy node (SG2 240ms) over JP (50ms)
  for (const m of composed.resolvedGroups.get('ai-group')) {
    if (m.subscriptionId === 'sub-a') m.exhausted = true;
  }
  delays = { [tagSg1]: 80, [tagSg2]: 240, [tagJp1]: 50 };
  const s7 = await scheduler.checkGroup('ai-group');
  assert.equal(s7.switched, true);
  assert.equal(s7.to, tagSg2);
  assert.match(s7.reason, /同地区\(SG\)/);
  for (const m of composed.resolvedGroups.get('ai-group')) m.exhausted = false;

  // 8. When current SG2 is slow (360ms) and JP is also > 300ms (340ms, diff 20ms < 50ms), avoid pointless region flap
  delays = { [tagSg1]: 380, [tagSg2]: 360, [tagJp1]: 340 };
  const s8 = await scheduler.checkGroup('ai-group');
  assert.equal(s8.switched, false);
  assert.equal(groupNow[groupOutboundTag('ai-group', 'default-proxy')], tagSg2);

  // 9. Bandwidth test prefers healthy same-region node (SG1 5 MB/s) over faster JP (20 MB/s)
  speeds = { [tagSg2]: 0.05, [tagSg1]: 5.0, [tagJp1]: 20.0 };
  await scheduler.runBandwidthTest({ groupId: 'ai-group', trigger: 'manual' });
  assert.equal(groupNow[groupOutboundTag('ai-group', 'default-proxy')], tagSg1);
  scheduler.stop();
});

test('HTTP policy APIs, multi-subscription toggle and static JS routes work end-to-end', async t => {
  const { controller, importSecond } = await subscriptionHarness(t);
  const secondId = await importSecond();
  const { server, token } = makeServer(controller);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (route, body) => {
    const res = await fetch(`${base}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Manager-Token': token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };

  // Static routing.js and groups.js served under whitelist
  const routingJs = await fetch(`${base}/routing.js`);
  const groupsJs = await fetch(`${base}/groups.js`);
  assert.equal(routingJs.status, 200);
  assert.equal(groupsJs.status, 200);

  // Enable policy with both subscriptions
  const nextPolicy = createDefaultPolicy(['local-original', secondId]);
  nextPolicy.rules.push({ id: 'r-test', enabled: true, type: 'domain_suffix', value: 'example.org', target: 'default-proxy' });
  const saved = await req('/api/policy', { policy: nextPolicy });
  assert.equal(saved.status, 200);

  const tested = await req('/api/policy/test', { input: 'sub.example.org' });
  assert.equal(tested.status, 200);
  assert.equal(tested.data.action, 'proxy');
  assert.equal(tested.data.source, 'custom');

  // Cannot delete an enabled subscription while in node pool
  const delBlocked = await req('/api/subscriptions/remove', { id: secondId });
  assert.equal(delBlocked.status, 409);

  // Toggle second subscription off -> now only 1 enabled
  const toggled = await req('/api/subscriptions/toggle', { id: secondId, enabled: false });
  assert.equal(toggled.status, 200);
  const state = await req('/api/state');
  assert.deepEqual(state.data.enabledSubscriptionIds, ['local-original']);
});

test('workspace real subscriptions + routing-policy.json compile cleanly and pass sing-box 1.14 check', async t => {
  const statePath = path.join(rootDirectory, 'manager', 'subscriptions', 'state.json');
  const policyPath = path.join(rootDirectory, 'manager', 'routing-policy.json');
  const basePath = path.join(rootDirectory, 'config.json');
  try {
    await Promise.all([access(statePath), access(policyPath), access(basePath)]);
  } catch {
    t.skip('Local workspace state files are gitignored and absent in a clean clone');
    return;
  }
  const rawState = JSON.parse(await readFile(statePath, 'utf8'));
  const rawPolicy = JSON.parse(await readFile(policyPath, 'utf8'));
  const base = JSON.parse((await readFile(basePath, 'utf8')).replace(/^\uFEFF/, ''));

  const enabledSubs = rawState.items.filter(item => rawPolicy.enabledSubscriptionIds.includes(item.id));
  assert.ok(enabledSubs.length >= 2, 'Expected both workspace subscriptions enabled');
  const configById = new Map();
  for (const item of enabledSubs) {
    const file = path.join(rootDirectory, 'manager', 'subscriptions', 'configs', item.id, `${item.configRevision}.json`);
    configById.set(item.id, { source: JSON.parse(await readFile(file, 'utf8')) });
  }
  const composed = composePolicyConfig(base, normalizePolicy(rawPolicy, rawState.items.map(i => i.id)), enabledSubs, configById);
  assert.equal(composed.source.route.final, 'direct');
  assert.ok(composed.resolvedGroups.get('default-proxy').length > 20);
  assert.ok(composed.resolvedGroups.get('ai-group').length > 10);

  const dir = await mkdtemp(path.join(tmpdir(), 'sb-real-policy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'runtime.json');
  await writeFile(file, JSON.stringify(runtimeConfig(composed.source, rootDirectory, 'secret', { subscriptionPort: 2335, speedtestPort: 2336 }), null, 2));
  await executeFile(path.join(rootDirectory, 'sing-box.exe'), ['check', '-c', file], { cwd: rootDirectory, timeout: 20000 });
});
