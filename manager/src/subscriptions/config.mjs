import path from 'node:path';
import { copyFile, stat } from 'node:fs/promises';
import { configuration } from '../core/config.mjs';
import { validateOutbounds } from './format.mjs';

export function composeSubscription(base, imported) {
  const baseline = configuration(base);
  const parsed = Array.isArray(imported) ? { outbounds: imported } : imported;
  imported = parsed.outbounds;
  validateOutbounds(imported);
  const selector = baseline.metadata.selector;
  const preserved = base.outbounds.filter(item => ['direct', 'block'].includes(item.type));
  const reserved = new Set([...preserved.map(item => item.tag), selector, 'subscription-auto']);
  const mapping = new Map();
  for (const item of imported) {
    if (item.type === 'direct') {
      const direct = preserved.find(entry => entry.type === 'direct');
      if (!direct) throw new Error('公共配置缺少直连出站。');
      mapping.set(item.tag, direct.tag);
      continue;
    }
    if (item.type === 'block') continue;
    if (item.tag === parsed.primary) { mapping.set(item.tag, selector); continue; }
    let tag = item.tag;
    while (reserved.has(tag)) tag = `subscription:${tag}`;
    reserved.add(tag); mapping.set(item.tag, tag);
  }
  const remap = name => {
    if (!mapping.has(name)) throw new Error('订阅分组包含已弃用的拒绝出站，无法完整转换。');
    return mapping.get(name);
  };
  const converted = imported.filter(item => !['direct', 'block'].includes(item.type)).map(item => {
    const copy = structuredClone(item); copy.tag = remap(item.tag);
    if (item.outbounds) copy.outbounds = item.outbounds.map(remap);
    if (item.default) copy.default = remap(item.default);
    if (item.detour) copy.detour = remap(item.detour);
    return copy;
  });
  const nodes = converted.filter(item => !['selector', 'urltest'].includes(item.type)).map(item => item.tag);
  const config = structuredClone(base);
  const entryGroups = (parsed.groups ?? []).map(remap);
  config.outbounds = parsed.primary ? [...preserved, ...converted] : [...preserved,
    { type: 'selector', tag: selector, outbounds: entryGroups.length ? [...entryGroups, ...nodes] : ['subscription-auto', ...nodes], default: entryGroups[0] ?? 'subscription-auto' },
    ...(entryGroups.length ? [] : [{ type: 'urltest', tag: 'subscription-auto', outbounds: nodes, url: 'https://www.gstatic.com/generate_204', interval: '10m', tolerance: 50 }]),
    ...converted];
  if (parsed.format === 'clash') mergeClash(config, parsed, remap);
  const available = new Set(config.outbounds.map(item => item.tag));
  const inspect = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (['outbound', 'detour', 'download_detour'].includes(key) && typeof entry === 'string' && !available.has(entry)) throw new Error('公共 DNS/路由引用了旧订阅的专属节点，无法安全合成。');
      inspect(entry);
    }
  };
  inspect(config.dns); inspect(config.route);
  configuration(config);
  return config;
}

function mergeClash(config, parsed, remap) {
  if (parsed.routeRules?.length) {
    const common = config.route?.rules ?? [];
    const priority = rule => (rule.action && rule.action !== 'route') || rule.clash_mode || rule.ip_is_private;
    const terminal = rule => typeof rule.outbound === 'string' && Object.keys(rule).every(key => ['action', 'outbound'].includes(key));
    if (common.some(rule => !priority(rule) && terminal(rule))) throw new Error('公共路由包含无条件终止规则，无法保真合并 Clash rules。');
    const rules = parsed.routeRules.map(rule => ({ ...structuredClone(rule), ...(rule.outbound ? { outbound: remap(rule.outbound) } : {}) }));
    config.route = { ...config.route, rules: [...common.filter(priority), ...rules, ...common.filter(rule => !priority(rule))] };
  }
  if (parsed.dns) {
    const base = config.dns ?? {};
    const reserved = new Set((base.servers ?? []).map(server => server.tag));
    const dnsTags = new Map();
    for (const server of parsed.dns.servers) {
      let tag = server.tag;
      while (reserved.has(tag)) tag = `subscription:${tag}`;
      reserved.add(tag); dnsTags.set(server.tag, tag);
    }
    const servers = parsed.dns.servers.map(server => {
      const copy = structuredClone(server); copy.tag = dnsTags.get(server.tag);
      if (copy.detour) {
        copy.detour = remap(copy.detour);
        const outbound = config.outbounds.find(item => item.tag === copy.detour);
        if (outbound?.type === 'direct' && Object.keys(outbound).every(key => ['type', 'tag'].includes(key))) delete copy.detour;
      }
      if (copy.domain_resolver) copy.domain_resolver = dnsTags.get(copy.domain_resolver);
      return copy;
    });
    const priority = rule => rule.clash_mode || ['predefined', 'reject'].includes(rule.action);
    const final = dnsTags.get(parsed.dns.final);
    config.dns = { ...base, servers: [...(base.servers ?? []), ...servers], strategy: parsed.dns.strategy,
      rules: [...(base.rules ?? []).filter(priority), ...parsed.dns.rules.map(rule => ({ ...structuredClone(rule), server: dnsTags.get(rule.server) })), { server: final }], final };
  }
}

export function isolateCache(config, root, id) {
  const copy = structuredClone(config);
  if (copy.experimental?.cache_file?.enabled && id !== 'local-original') copy.experimental.cache_file.path = path.join(root, 'manager', 'subscriptions', 'cache', `${id}.db`);
  return copy;
}

// A cold subscription cache makes sing-box fetch remote rule sets through an
// unverified node before it is running; reuse the cache asserted by the base config.
export async function seedSubscriptionCache(source, root, id) {
  const cache = source?.experimental?.cache_file;
  if (id === 'local-original' || !cache?.enabled || !cache.path) return false;
  const base = path.join(root, 'cache.db');
  if (!(await stat(base).catch(() => null))) return false;
  await copyFile(base, cache.path);
  return true;
}
