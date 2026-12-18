import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { configuration } from '../core/config.mjs';
import { PRESET_BY_ID } from './presets.mjs';
import { compileMatcher, groupRefId, isGroupRef, isInfoNode, nodeKeyOf } from './policy.mjs';

export const SPEEDTEST_GROUP_TAG = 'speedtest-probe';
const RESERVED_TAGS = new Set(['direct', 'block', 'select', SPEEDTEST_GROUP_TAG]);

export function groupOutboundTag(groupId, defaultGroupId) {
  return groupId === defaultGroupId ? 'select' : `group:${groupId}`;
}

export function buildNodePool(enabledSubscriptions, configById) {
  const multi = enabledSubscriptions.length > 1;
  const usedTags = new Set(RESERVED_TAGS);
  const pooled = [];
  const byKey = new Map();
  const byTag = new Map();

  for (const sub of enabledSubscriptions) {
    const loaded = configById.get(sub.id);
    if (!loaded?.source?.outbounds) continue;
    const rawNodes = loaded.source.outbounds.filter(item => !['direct', 'block', 'selector', 'urltest'].includes(item.type));
    const localTagMap = new Map();
    const entries = [];
    for (const raw of rawNodes) {
      const key = nodeKeyOf(sub.id, raw.tag);
      let baseTag = multi ? `[${sub.name}] ${raw.tag}` : raw.tag;
      let outboundTag = baseTag;
      let suffix = 2;
      while (usedTags.has(outboundTag) || outboundTag.startsWith('group:')) {
        outboundTag = `${baseTag} #${suffix++}`;
      }
      usedTags.add(outboundTag);
      localTagMap.set(raw.tag, outboundTag);
      const entry = {
        key,
        outboundTag,
        rawTag: raw.tag,
        type: raw.type,
        subscriptionId: sub.id,
        subscriptionName: sub.name,
        exhausted: Boolean(sub.usage?.status === 'known' && sub.usage?.exhausted),
        isInfo: isInfoNode(raw.tag),
        outbound: structuredClone(raw),
      };
      entry.outbound.tag = outboundTag;
      entries.push(entry);
    }
    for (const entry of entries) {
      if (entry.outbound.detour) {
        if (localTagMap.has(entry.outbound.detour)) entry.outbound.detour = localTagMap.get(entry.outbound.detour);
        else if (entry.outbound.detour !== 'direct') delete entry.outbound.detour;
      }
      pooled.push(entry);
      byKey.set(entry.key, entry);
      byTag.set(entry.outboundTag, entry);
    }
  }
  return { pooled, byKey, byTag };
}

export function resolveGroupMembers(group, policy, pool) {
  const groupsById = new Map(policy.groups.map(item => [item.id, item]));
  const subFilter = group.subscriptionIds?.length ? new Set(group.subscriptionIds) : null;
  const includeMatcher = compileMatcher(group.include);
  const excludeMatcher = compileMatcher(group.exclude);
  const manualIncludeSet = new Set(group.manualInclude ?? []);
  const manualExcludeSet = new Set(group.manualExclude ?? []);

  const matchedKeys = new Set();
  for (const node of pool.pooled) {
    if (manualExcludeSet.has(node.key)) continue;
    if (policy.excludeInfoNodes && node.isInfo && !manualIncludeSet.has(node.key)) continue;
    if (subFilter && !subFilter.has(node.subscriptionId)) continue;
    const haystack = `${node.rawTag} ${node.subscriptionName}`;
    if (includeMatcher && !includeMatcher(haystack)) continue;
    if (excludeMatcher && excludeMatcher(haystack)) continue;
    matchedKeys.add(node.key);
  }

  // Add manual inclusions (both direct nodes and nested sub-groups)
  for (const entry of group.manualInclude ?? []) {
    if (manualExcludeSet.has(entry)) continue;
    if (isGroupRef(entry)) {
      const refId = groupRefId(entry);
      if (refId && refId !== group.id && groupsById.has(refId)) matchedKeys.add(entry);
    } else if (pool.byKey.has(entry)) {
      matchedKeys.add(entry);
    }
  }

  const ordered = [];
  const added = new Set();
  const pushKey = key => {
    if (!matchedKeys.has(key) || added.has(key)) return;
    added.add(key);
    ordered.push(key);
  };
  for (const key of group.order ?? []) pushKey(key);
  // Put nested group references before auto-matched nodes unless ordered explicitly
  for (const key of group.manualInclude ?? []) if (isGroupRef(key)) pushKey(key);
  for (const node of pool.pooled) pushKey(node.key);
  for (const key of matchedKeys) pushKey(key);

  return ordered.map(key => {
    if (isGroupRef(key)) {
      const refId = groupRefId(key);
      const targetGroup = groupsById.get(refId);
      return {
        key,
        kind: 'group',
        groupId: refId,
        outboundTag: groupOutboundTag(refId, policy.defaultGroupId),
        label: targetGroup?.name ?? refId,
        subscriptionId: null,
        subscriptionName: null,
        exhausted: false,
      };
    }
    const node = pool.byKey.get(key);
    return {
      key: node.key,
      kind: 'node',
      groupId: null,
      outboundTag: node.outboundTag,
      label: node.rawTag,
      subscriptionId: node.subscriptionId,
      subscriptionName: node.subscriptionName,
      exhausted: node.exhausted,
      type: node.type,
    };
  });
}

function buildDns(baseSource, policy) {
  const baseServers = baseSource.dns?.servers ?? [];
  const localServer = structuredClone(baseServers.find(item => item.tag === 'local') ?? { type: 'https', tag: 'local', server: '223.5.5.5' });
  const remoteServer = structuredClone(baseServers.find(item => item.tag === 'remote') ?? { type: 'https', tag: 'remote', server: '8.8.8.8', detour: 'select' });
  remoteServer.detour = 'select';
  delete localServer.detour;

  const rules = [
    { clash_mode: 'global', server: 'remote' },
    { clash_mode: 'direct', server: 'local' },
  ];

  // Custom domain rules -> matching DNS server
  for (const rule of policy.rules) {
    if (!rule.enabled || rule.type === 'ip_cidr') continue;
    const match = { [rule.type]: rule.value };
    if (rule.target === 'reject') rules.push({ ...match, action: 'predefined', rcode: 'REFUSED' });
    else if (rule.target === 'direct') rules.push({ ...match, server: 'local' });
    else rules.push({ ...match, server: 'remote' });
  }

  // Enabled presets -> remote DNS if routing to proxy, local if direct, refused if reject
  for (const presetEntry of policy.presets) {
    if (!presetEntry.enabled) continue;
    const catalog = PRESET_BY_ID.get(presetEntry.id);
    if (!catalog?.domain_suffix?.length) continue;
    const match = { domain_suffix: [...catalog.domain_suffix] };
    if (presetEntry.target === 'reject') rules.push({ ...match, action: 'predefined', rcode: 'REFUSED' });
    else if (presetEntry.target === 'direct') rules.push({ ...match, server: 'local' });
    else rules.push({ ...match, server: 'remote' });
  }

  if (policy.defaultPolicy === 'proxy') {
    rules.push({ rule_set: 'geosite-cn', server: 'local' });
  }

  return {
    servers: [localServer, remoteServer],
    rules,
    final: policy.defaultPolicy === 'proxy' ? 'remote' : 'local',
    strategy: baseSource.dns?.strategy ?? 'prefer_ipv4',
  };
}

function buildRoute(baseSource, policy) {
  const inbounds = (baseSource.inbounds ?? [])
    .filter(item => ['mixed', 'socks', 'http'].includes(item.type))
    .map(item => item.tag)
    .filter(Boolean);

  const targetAction = target => {
    if (target === 'reject') return { action: 'reject' };
    if (target === 'direct') return { action: 'route', outbound: 'direct' };
    return { action: 'route', outbound: groupOutboundTag(target, policy.defaultGroupId) };
  };

  const rules = [];
  if (inbounds.length) {
    rules.push({ action: 'sniff', inbound: inbounds });
    rules.push({ action: 'resolve', strategy: 'prefer_ipv4', inbound: inbounds });
  }
  rules.push({ protocol: 'dns', action: 'hijack-dns' });
  rules.push({ clash_mode: 'direct', outbound: 'direct' });
  rules.push({ clash_mode: 'global', outbound: 'select' });
  rules.push({ ip_is_private: true, outbound: 'direct' });

  for (const rule of policy.rules) {
    if (!rule.enabled) continue;
    rules.push({ [rule.type]: rule.value, ...targetAction(rule.target) });
  }

  for (const presetEntry of policy.presets) {
    if (!presetEntry.enabled) continue;
    const catalog = PRESET_BY_ID.get(presetEntry.id);
    if (!catalog) continue;
    const action = targetAction(presetEntry.target);
    if (catalog.domain_suffix?.length) {
      rules.push({ domain_suffix: [...catalog.domain_suffix], ...action });
    }
    if (catalog.ip_cidr?.length) {
      rules.push({ ip_cidr: [...catalog.ip_cidr], ...action });
    }
  }

  let ruleSet = [];
  if (policy.defaultPolicy === 'proxy') {
    const baseSets = baseSource.route?.rule_set ?? [];
    const geositeCn = baseSets.find(item => item.tag === 'geosite-cn') ?? {
      type: 'remote', tag: 'geosite-cn', format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs',
      download_detour: 'select',
    };
    const geoipCn = baseSets.find(item => item.tag === 'geoip-cn') ?? {
      type: 'remote', tag: 'geoip-cn', format: 'binary',
      url: 'https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs',
      download_detour: 'select',
    };
    ruleSet = [structuredClone(geositeCn), structuredClone(geoipCn)];
    for (const item of ruleSet) if (item.download_detour) item.download_detour = 'select';
    rules.push({ rule_set: ['geosite-cn', 'geoip-cn'], outbound: 'direct' });
  }

  const route = {
    auto_detect_interface: baseSource.route?.auto_detect_interface ?? true,
    default_domain_resolver: baseSource.route?.default_domain_resolver ?? { server: 'local', strategy: 'prefer_ipv4' },
    final: policy.defaultPolicy === 'proxy' ? 'select' : 'direct',
    rules,
  };
  if (ruleSet.length) route.rule_set = ruleSet;
  return route;
}

export function composePolicyConfig(baseSource, policy, enabledSubscriptions, configById, options = {}) {
  const pool = buildNodePool(enabledSubscriptions, configById);
  const resolvedGroups = new Map();
  const groupOutbounds = [];

  for (const group of policy.groups) {
    const members = resolveGroupMembers(group, policy, pool);
    resolvedGroups.set(group.id, members);
    const tag = groupOutboundTag(group.id, policy.defaultGroupId);
    const memberTags = members.map(item => item.outboundTag);
    const preferredKey = group.selected;
    const preferredMember = preferredKey ? members.find(item => item.key === preferredKey || item.outboundTag === preferredKey) : null;
    const firstAvailable = policy.skipExhaustedSubscriptions
      ? (members.find(item => !item.exhausted) ?? members[0])
      : members[0];
    const defaultMember = preferredMember?.outboundTag ?? firstAvailable?.outboundTag ?? 'direct';
    groupOutbounds.push({
      type: 'selector',
      tag,
      outbounds: memberTags.length ? memberTags : ['direct'],
      default: defaultMember,
    });
  }

  const usablePoolTags = pool.pooled.filter(node => !policy.excludeInfoNodes || !node.isInfo).map(node => node.outboundTag);
  const speedtestTags = usablePoolTags.length ? usablePoolTags : pool.pooled.map(node => node.outboundTag);
  const speedtestOutbound = {
    type: 'selector',
    tag: SPEEDTEST_GROUP_TAG,
    outbounds: speedtestTags.length ? speedtestTags : ['direct'],
    default: speedtestTags[0] ?? 'direct',
  };

  const compiled = structuredClone(baseSource);
  compiled.outbounds = [
    { type: 'direct', tag: 'direct' },
    ...groupOutbounds,
    speedtestOutbound,
    ...pool.pooled.map(entry => entry.outbound),
  ];
  compiled.dns = buildDns(baseSource, policy);
  compiled.route = buildRoute(baseSource, policy);

  const parsed = configuration(compiled, options);
  return {
    ...parsed,
    pool,
    resolvedGroups,
  };
}

// --- Pure deterministic route match tester for UI troubleshooting ---

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
}

function ipv6ToBigInt(ip) {
  let normalized = ip.toLowerCase();
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    const v4 = ipv4ToInt(normalized.slice(lastColon + 1));
    normalized = `${normalized.slice(0, lastColon)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const [head, tail] = normalized.split('::');
  const left = head ? head.split(':').filter(Boolean) : [];
  const right = tail ? tail.split(':').filter(Boolean) : [];
  const missing = tail === undefined ? 0 : 8 - left.length - right.length;
  const parts = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  return parts.reduce((acc, part) => (acc << 16n) | BigInt(parseInt(part || '0', 16)), 0n);
}

function ipInCidr(ip, cidr) {
  const [net, prefixText] = cidr.split('/');
  const family = isIP(ip);
  if (!family || family !== isIP(net)) return false;
  const prefix = Number(prefixText);
  if (family === 4) {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ipv4ToInt(ip) & mask) === (ipv4ToInt(net) & mask);
  }
  const shift = BigInt(128 - prefix);
  return (ipv6ToBigInt(ip) >> shift) === (ipv6ToBigInt(net) >> shift);
}

function isPrivateIp(ip) {
  const family = isIP(ip);
  if (family === 4) {
    return ['10.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].some(cidr => ipInCidr(ip, cidr));
  }
  if (family === 6) {
    return ['::1/128', 'fc00::/7', 'fe80::/10'].some(cidr => ipInCidr(ip, cidr));
  }
  return false;
}

function domainMatchesSuffix(host, suffix) {
  const clean = suffix.replace(/^\./, '').toLowerCase();
  return host === clean || host.endsWith(`.${clean}`);
}

function domainMatchesBypass(host, bypassDomains) {
  for (const entry of bypassDomains) {
    const value = String(entry ?? '').trim().toLowerCase();
    if (!value) continue;
    if (value.startsWith('*.')) {
      const base = value.slice(2);
      if (host === base || host.endsWith(`.${base}`)) return value;
    } else if (host === value) {
      return value;
    }
  }
  return null;
}

function parseQueryHost(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) throw new Error('请输入要测试的域名、网址或 IP。');
  let host = trimmed;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
    try { host = new URL(host).hostname; }
    catch { throw new Error('无法解析输入的网址。'); }
  } else {
    host = host.split('/')[0].trim();
    if (host.startsWith('[')) {
      const end = host.indexOf(']');
      host = end > 0 ? host.slice(1, end) : host;
    } else if ((host.match(/:/g) ?? []).length === 1) {
      host = host.split(':')[0];
    }
  }
  host = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host) throw new Error('请输入有效的域名或 IP。');
  if (isIP(host)) return { host, isIp: true };
  const ascii = domainToASCII(host);
  if (!ascii || /[\s/:;\\?#@%*]/.test(ascii)) throw new Error('请输入有效的域名或 IP。');
  return { host: ascii, isIp: false };
}

export function testRouteMatch(rawInput, policy, bypassDomains = []) {
  const { host, isIp } = parseQueryHost(rawInput);
  const groupNames = new Map((policy.groups ?? []).map(group => [group.id, group.name]));
  const describeTarget = target => {
    if (target === 'direct') return { action: 'direct', target: 'direct', targetLabel: '直连' };
    if (target === 'reject') return { action: 'reject', target: 'reject', targetLabel: '拦截' };
    const id = groupNames.has(target) ? target : policy.defaultGroupId;
    return { action: 'proxy', target: id, targetLabel: groupNames.get(id) ?? '默认代理' };
  };

  if (host === 'localhost' || (isIp && isPrivateIp(host))) {
    return { input: host, ...describeTarget('direct'), source: 'system', ruleLabel: '内网 / 本地地址直连', matched: host };
  }

  const bypassMatch = domainMatchesBypass(host, bypassDomains);
  if (bypassMatch) {
    return { input: host, action: 'bypass', target: 'bypass', targetLabel: '系统代理直连绕过', source: 'bypass', ruleLabel: 'Windows 系统代理直连域名（不经 sing-box）', matched: bypassMatch };
  }

  for (const rule of policy.rules ?? []) {
    if (!rule.enabled) continue;
    let hit = false;
    if (rule.type === 'domain' && !isIp && host === rule.value) hit = true;
    else if (rule.type === 'domain_suffix' && !isIp && domainMatchesSuffix(host, rule.value)) hit = true;
    else if (rule.type === 'domain_keyword' && !isIp && host.includes(rule.value)) hit = true;
    else if (rule.type === 'ip_cidr' && isIp && ipInCidr(host, rule.value)) hit = true;
    if (hit) {
      const typeLabels = { domain: '精确域名', domain_suffix: '域名后缀', domain_keyword: '域名关键词', ip_cidr: 'IP 段' };
      return {
        input: host,
        ...describeTarget(rule.target),
        source: 'custom',
        ruleId: rule.id,
        ruleLabel: `自定义规则（${typeLabels[rule.type]}）${rule.note ? ` · ${rule.note}` : ''}`,
        matched: rule.value,
      };
    }
  }

  for (const entry of policy.presets ?? []) {
    if (!entry.enabled) continue;
    const catalog = PRESET_BY_ID.get(entry.id);
    if (!catalog) continue;
    if (!isIp) {
      const suffix = (catalog.domain_suffix ?? []).find(item => domainMatchesSuffix(host, item));
      if (suffix) {
        return {
          input: host,
          ...describeTarget(entry.target),
          source: 'preset',
          presetId: catalog.id,
          ruleLabel: `预设服务包 · ${catalog.name}`,
          matched: suffix,
        };
      }
    } else {
      const cidr = (catalog.ip_cidr ?? []).find(item => ipInCidr(host, item));
      if (cidr) {
        return {
          input: host,
          ...describeTarget(entry.target),
          source: 'preset',
          presetId: catalog.id,
          ruleLabel: `预设服务包 · ${catalog.name}`,
          matched: cidr,
        };
      }
    }
  }

  if (policy.defaultPolicy === 'proxy') {
    return {
      input: host,
      ...describeTarget(policy.defaultGroupId),
      source: 'fallback',
      ruleLabel: '兜底规则（黑名单模式：若不在国内库 geosite-cn/geoip-cn 中则走默认代理）',
      matched: 'final',
    };
  }
  return {
    input: host,
    ...describeTarget('direct'),
    source: 'fallback',
    ruleLabel: '兜底规则（白名单模式：未命中代理规则，默认直连国内网络）',
    matched: 'final',
  };
}
