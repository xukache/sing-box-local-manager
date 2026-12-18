import { parseDocument, stringify } from 'yaml';

const clientRootKeys = new Set([
  'port', 'socks-port', 'redir-port', 'tproxy-port', 'mixed-port', 'allow-lan', 'bind-address', 'mode', 'log-level', 'ipv6',
  'external-controller', 'external-ui', 'secret', 'unified-delay', 'tcp-concurrent', 'interface-name', 'routing-mark',
  'find-process-mode', 'global-client-fingerprint', 'geodata-mode', 'geo-auto-update', 'geox-url', 'geodata-loader',
  'profile', 'hosts', 'tun', 'sniffer', 'ntp', 'experimental', 'listeners', 'keep-alive-interval', 'keep-alive-idle',
  'authentication', 'skip-auth-prefixes', 'lan-allowed-ips', 'lan-disallowed-ips',
]);
const infoNodePattern = /^(剩余流量|距离下次重置|套餐到期|最新官网|发送邮件|注意|以下节点)/;
const supportedTypes = new Set(['ss', 'trojan', 'vless', 'hysteria2', 'anytls']);
const supportedNetworks = new Set(['tcp', 'ws', 'grpc']);

export function prepareClashImport(content) {
  if (typeof content !== 'string' || !content.trim()) return null;
  let document;
  try {
    const parsed = parseDocument(content.replace(/^\uFEFF/, ''), { uniqueKeys: true });
    if (parsed.errors.length) return null;
    document = parsed.toJS({ maxAliasCount: 100 });
  } catch { return null; }
  if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
  if (Array.isArray(document.outbounds) || !Array.isArray(document.proxies) || !document.proxies.length) return null;

  const notes = [];
  const cleaned = structuredClone(document);
  const removedRoot = [];
  for (const key of Object.keys(cleaned)) {
    if (!clientRootKeys.has(key)) continue;
    delete cleaned[key]; removedRoot.push(key);
  }
  const dnsRemoved = Object.hasOwn(cleaned, 'dns');
  if (dnsRemoved) delete cleaned.dns;

  const droppedNodes = new Set();
  const keptProxies = [];
  let infoNodes = 0, unsupportedNodes = 0, vlessDefaults = 0;
  for (const proxy of cleaned.proxies) {
    if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy)) { keptProxies.push(proxy); continue; }
    const name = typeof proxy.name === 'string' ? proxy.name.trim() : '';
    if (name && infoNodePattern.test(name)) { droppedNodes.add(proxy.name); infoNodes++; continue; }
    if (!supportedTypes.has(proxy.type) || (proxy.network !== undefined && !supportedNetworks.has(proxy.network))) {
      if (name) droppedNodes.add(proxy.name);
      unsupportedNodes++; continue;
    }
    if (proxy.type === 'vless') {
      if (Object.hasOwn(proxy, 'flow') && proxy.flow === null) { delete proxy.flow; vlessDefaults++; }
      for (const [key, accepted] of [['alterId', '0'], ['cipher', 'auto'], ['encryption', 'none']]) {
        if (!Object.hasOwn(proxy, key) || String(proxy[key]) !== accepted) continue;
        delete proxy[key]; vlessDefaults++;
      }
    }
    keptProxies.push(proxy);
  }
  cleaned.proxies = keptProxies;
  if (!cleaned.proxies.length) throw new Error('订阅清洗后没有可用节点。');

  const droppedGroups = new Set();
  let groups = Array.isArray(cleaned['proxy-groups']) ? cleaned['proxy-groups'] : undefined;
  if (groups) {
    for (const group of groups) {
      if (!group || !Array.isArray(group.proxies)) continue;
      group.proxies = group.proxies.filter(name => !droppedNodes.has(name));
      if (group.default && droppedNodes.has(group.default)) delete group.default;
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const group of groups) {
        if (!group || typeof group !== 'object' || droppedGroups.has(group.name) || !Array.isArray(group.proxies)) continue;
        group.proxies = group.proxies.filter(name => !droppedGroups.has(name));
        if (group.default && droppedGroups.has(group.default)) delete group.default;
        if (!group.proxies.length) { droppedGroups.add(group.name); changed = true; }
      }
    }
    if (droppedGroups.size) {
      groups = groups.filter(group => !(group && typeof group === 'object' && droppedGroups.has(group.name)));
      cleaned['proxy-groups'] = groups;
    }
  }

  let fallbackConverted = 0;
  for (const group of cleaned['proxy-groups'] ?? []) {
    if (!group || group.type !== 'fallback' || !group.url || group.interval === undefined) continue;
    group.type = 'url-test'; fallbackConverted++;
  }

  const primary = (cleaned['proxy-groups'] ?? []).find(group => group?.type === 'select')?.name;
  const droppedTargets = new Set([...droppedNodes, ...droppedGroups]);
  let geoipDropped = 0, noResolveStripped = 0, targetDropped = 0, matchDropped = 0;
  if (Array.isArray(cleaned.rules)) {
    const lastIndex = cleaned.rules.length - 1;
    const rules = [];
    for (const [index, rule] of cleaned.rules.entries()) {
      if (typeof rule !== 'string') { rules.push(rule); continue; }
      const parts = rule.split(',').map(part => part.trim());
      if (parts[0] === 'GEOIP') { geoipDropped++; continue; }
      if (parts.length === 4 && parts[3] === 'no-resolve') { parts.pop(); noResolveStripped++; }
      const target = parts[0] === 'MATCH' ? parts[1] : parts[2];
      if (target && droppedTargets.has(target)) { targetDropped++; continue; }
      if (parts[0] === 'MATCH' && index === lastIndex && primary && target === primary) { matchDropped++; continue; }
      rules.push(parts.join(','));
    }
    cleaned.rules = rules;
  }

  if (removedRoot.length) notes.push(`移除 Clash 客户端根字段：${removedRoot.join('、')}`);
  if (dnsRemoved) notes.push('移除 dns 段：fake-ip 和多解析器池不受支持，使用管理器现有 DNS');
  if (infoNodes) notes.push(`移除信息占位节点：${infoNodes} 个`);
  if (unsupportedNodes) notes.push(`移除不支持的节点：${unsupportedNodes} 个`);
  if (vlessDefaults) notes.push(`移除 VLESS 默认字段：${vlessDefaults} 个`);
  if (droppedGroups.size) notes.push(`移除无可用成员的分组：${droppedGroups.size} 个`);
  if (fallbackConverted) notes.push(`fallback → url-test：${fallbackConverted} 个分组`);
  if (geoipDropped) notes.push(`移除 GEOIP 规则：${geoipDropped} 条`);
  if (noResolveStripped) notes.push(`移除 no-resolve 标记：${noResolveStripped} 条`);
  if (targetDropped) notes.push(`移除指向已删除节点/分组的规则：${targetDropped} 条`);
  if (matchDropped) notes.push('移除指向主选择组的 MATCH：最终出站仍是该组');

  return { content: stringify(cleaned, { lineWidth: 0 }), notes, document: cleaned };
}
