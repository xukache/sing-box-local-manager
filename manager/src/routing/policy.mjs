import path from 'node:path';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { readJson, writeJson } from '../core/config.mjs';
import { PRESET_CATALOG, PRESET_BY_ID } from './presets.mjs';

export const POLICY_FILE = 'routing-policy.json';
export const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';
export const DEFAULT_BANDWIDTH_URL = 'https://speed.cloudflare.com/__down';
export const DEFAULT_INTERVAL_MINUTES = 30;
export const DEFAULT_TOLERANCE_MS = 50;
export const DEFAULT_TIMEOUT_MS = 5000;
export const DEFAULT_BANDWIDTH_BYTES = 1572864; // 1.5 MB

const INFO_NODE_PATTERN = /(?:剩余流量|距离下次|套餐到期|最新官网|官网|发送邮件|注意[:：]|不推荐|流量重置|过期时间|到期时间|重置剩余|群组|频道|客服|通知|tg群|失联|防失联|续费)/i;
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const RULE_TYPES = new Set(['domain_suffix', 'domain', 'domain_keyword', 'ip_cidr']);
const STRATEGIES = new Set(['urltest', 'fallback', 'selector', 'sticky']);

export function isInfoNode(name) {
  return INFO_NODE_PATTERN.test(String(name ?? ''));
}

export function nodeKeyOf(subscriptionId, rawTag) {
  return `${subscriptionId}::${rawTag}`;
}

export function parseNodeKey(key) {
  const value = String(key ?? '');
  const index = value.indexOf('::');
  if (index <= 0) return null;
  return { subscriptionId: value.slice(0, index), rawTag: value.slice(index + 2) };
}

export function isGroupRef(value) {
  return typeof value === 'string' && value.startsWith('group:') && value.length > 6;
}

export function groupRefId(value) {
  return isGroupRef(value) ? value.slice(6) : null;
}

function validCidr(value) {
  const parts = String(value ?? '').trim().split('/');
  if (parts.length !== 2) return false;
  const family = isIP(parts[0]);
  if (!family || !/^\d+$/.test(parts[1])) return false;
  const prefix = Number(parts[1]);
  return prefix >= 0 && prefix <= (family === 4 ? 32 : 128);
}

function normalizeDomain(raw) {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, '');
  if (!cleaned || /[\s/:;\\?#@%*]/.test(cleaned)) return '';
  const ascii = domainToASCII(cleaned);
  if (!ascii || ascii.length > 253) return '';
  if (!ascii.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return '';
  return ascii;
}

function cleanString(value, max = 300) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > max || /[\u0000-\u001f]/.test(text)) throw new Error('文本内容包含非法字符或超出长度限制。');
  return text;
}

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function normalizeTestUrl(value, fallback = DEFAULT_TEST_URL) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return fallback;
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error('测速地址格式无效。'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('测速地址仅支持不含账号密码的 http/https 链接。');
  }
  return parsed.href;
}

export function createDefaultPolicy(subscriptionIds = []) {
  const enabledIds = [...new Set(subscriptionIds.filter(Boolean))];
  return {
    schemaVersion: 1,
    enabled: true,
    defaultPolicy: 'direct',
    ignoreSubscriptionRules: true,
    enabledSubscriptionIds: enabledIds,
    defaultGroupId: 'default-proxy',
    excludeInfoNodes: true,
    skipExhaustedSubscriptions: true,
    notifications: { desktop: true },
    presets: PRESET_CATALOG.map(preset => ({
      id: preset.id,
      enabled: ['ai', 'google', 'github'].includes(preset.id),
      target: preset.id === 'ai' ? 'ai-group' : 'default-proxy',
    })),
    rules: [],
    groups: [
      {
        id: 'default-proxy',
        name: '默认代理',
        strategy: 'urltest',
        subscriptionIds: [],
        include: '',
        exclude: '香港|台湾|HongKong|Taiwan|不推荐|0\\.1x',
        manualInclude: [],
        manualExclude: [],
        order: [],
        intervalMinutes: DEFAULT_INTERVAL_MINUTES,
        toleranceMs: DEFAULT_TOLERANCE_MS,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        testUrl: DEFAULT_TEST_URL,
        bandwidthTest: { enabled: false, intervalMinutes: 120, bytes: DEFAULT_BANDWIDTH_BYTES },
        selected: null,
      },
      {
        id: 'ai-group',
        name: 'AI 专用',
        strategy: 'urltest',
        subscriptionIds: [],
        include: '新加坡|日本|美国|Singapore|Japan|U\\.S\\.',
        exclude: '香港|台湾|HongKong|Taiwan|不推荐|0\\.1x',
        manualInclude: [],
        manualExclude: [],
        order: [],
        intervalMinutes: DEFAULT_INTERVAL_MINUTES,
        toleranceMs: DEFAULT_TOLERANCE_MS,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        testUrl: DEFAULT_TEST_URL,
        bandwidthTest: { enabled: false, intervalMinutes: 120, bytes: DEFAULT_BANDWIDTH_BYTES },
        selected: null,
      },
    ],
  };
}

export function normalizePolicy(input, availableSubscriptionIds = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('路由与节点组策略必须是对象。');
  }
  const availableSet = new Set(availableSubscriptionIds);
  const enabled = Boolean(input.enabled);
  const defaultPolicy = input.defaultPolicy === 'proxy' ? 'proxy' : 'direct';
  const ignoreSubscriptionRules = input.ignoreSubscriptionRules !== false;
  const excludeInfoNodes = input.excludeInfoNodes !== false;
  const skipExhaustedSubscriptions = input.skipExhaustedSubscriptions !== false;
  const notifications = {
    desktop: input.notifications?.desktop !== false,
  };

  let enabledSubscriptionIds = Array.isArray(input.enabledSubscriptionIds)
    ? [...new Set(input.enabledSubscriptionIds.filter(id => typeof id === 'string' && (!availableSet.size || availableSet.has(id))))]
    : [...availableSet];
  if (enabled && availableSet.size && !enabledSubscriptionIds.length) {
    enabledSubscriptionIds = [availableSubscriptionIds[0]];
  }

  const rawGroups = Array.isArray(input.groups) && input.groups.length
    ? input.groups
    : createDefaultPolicy(enabledSubscriptionIds).groups;
  if (rawGroups.length > 40) throw new Error('自定义节点组数量不能超过 40 个。');

  const seenGroupIds = new Set();
  const seenGroupNames = new Set();
  const groups = rawGroups.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`节点组第 ${index + 1} 项无效。`);
    const id = String(entry.id ?? '').trim().toLowerCase();
    if (!ID_PATTERN.test(id) || id === 'direct' || id === 'reject' || seenGroupIds.has(id)) {
      throw new Error(`节点组 ID 无效或重复：${id || `(第 ${index + 1} 项)`}`);
    }
    seenGroupIds.add(id);
    const name = cleanString(entry.name, 60);
    if (!name) throw new Error(`节点组 ${id} 缺少名称。`);
    if (seenGroupNames.has(name)) throw new Error(`节点组名称重复：${name}`);
    seenGroupNames.add(name);
    const strategy = STRATEGIES.has(entry.strategy) ? entry.strategy : 'urltest';
    const include = cleanString(entry.include ?? '', 300);
    const exclude = cleanString(entry.exclude ?? '', 300);
    for (const [label, pattern] of [['包含筛选', include], ['排除筛选', exclude]]) {
      if (pattern && pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) {
        try { new RegExp(pattern.slice(1, -1), 'i'); }
        catch { throw new Error(`节点组「${name}」的${label}正则无效。`); }
      }
    }
    const subscriptionIds = Array.isArray(entry.subscriptionIds)
      ? [...new Set(entry.subscriptionIds.filter(item => typeof item === 'string' && (!availableSet.size || availableSet.has(item))))]
      : [];
    const manualInclude = Array.isArray(entry.manualInclude)
      ? [...new Set(entry.manualInclude.filter(item => typeof item === 'string' && item.trim() && item.length <= 400))]
      : [];
    const manualExclude = Array.isArray(entry.manualExclude)
      ? [...new Set(entry.manualExclude.filter(item => typeof item === 'string' && item.trim() && item.length <= 400))]
      : [];
    const order = Array.isArray(entry.order)
      ? [...new Set(entry.order.filter(item => typeof item === 'string' && item.trim() && item.length <= 400))]
      : [];
    const bw = entry.bandwidthTest && typeof entry.bandwidthTest === 'object' ? entry.bandwidthTest : {};
    return {
      id,
      name,
      strategy,
      subscriptionIds,
      include,
      exclude,
      manualInclude,
      manualExclude,
      order,
      intervalMinutes: clampInt(entry.intervalMinutes, DEFAULT_INTERVAL_MINUTES, 1, 1440),
      toleranceMs: clampInt(entry.toleranceMs, DEFAULT_TOLERANCE_MS, 0, 5000),
      timeoutMs: clampInt(entry.timeoutMs, DEFAULT_TIMEOUT_MS, 1000, 30000),
      testUrl: normalizeTestUrl(entry.testUrl, DEFAULT_TEST_URL),
      bandwidthTest: {
        enabled: Boolean(bw.enabled),
        intervalMinutes: clampInt(bw.intervalMinutes, 120, 15, 1440),
        bytes: clampInt(bw.bytes, DEFAULT_BANDWIDTH_BYTES, 262144, 10485760),
      },
      selected: typeof entry.selected === 'string' && entry.selected.trim() ? entry.selected.trim() : null,
    };
  });

  const groupIds = new Set(groups.map(group => group.id));
  const defaultGroupId = groupIds.has(input.defaultGroupId) ? input.defaultGroupId : groups[0].id;

  // Validate no self-reference or cycles in group references
  const graph = new Map(groups.map(group => [group.id, group.manualInclude.map(groupRefId).filter(Boolean)]));
  for (const group of groups) {
    const refs = graph.get(group.id);
    for (const ref of refs) {
      if (!groupIds.has(ref)) throw new Error(`节点组「${group.name}」引用了不存在的子组：${ref}`);
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = id => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error('节点组之间存在循环嵌套引用，请检查子组配置。');
    visiting.add(id);
    for (const next of graph.get(id) ?? []) visit(next);
    visiting.delete(id);
    visited.add(id);
  };
  for (const group of groups) visit(group.id);

  const validTarget = target => {
    if (target === 'direct' || target === 'reject') return target;
    if (groupIds.has(target)) return target;
    return defaultGroupId;
  };

  const presetMap = new Map();
  if (Array.isArray(input.presets)) {
    for (const entry of input.presets) {
      if (!entry || !PRESET_BY_ID.has(entry.id) || presetMap.has(entry.id)) continue;
      presetMap.set(entry.id, {
        id: entry.id,
        enabled: Boolean(entry.enabled),
        target: validTarget(entry.target),
      });
    }
  }
  const presets = [];
  // Preserve user ordering for known presets, then append any new catalog items
  for (const entry of presetMap.values()) presets.push(entry);
  for (const catalog of PRESET_CATALOG) {
    if (!presetMap.has(catalog.id)) {
      presets.push({ id: catalog.id, enabled: false, target: defaultGroupId });
    }
  }

  const rawRules = Array.isArray(input.rules) ? input.rules : [];
  if (rawRules.length > 500) throw new Error('自定义规则数量不能超过 500 条。');
  const seenRuleIds = new Set();
  const rules = rawRules.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`自定义规则第 ${index + 1} 项无效。`);
    const type = String(entry.type ?? '').trim();
    if (!RULE_TYPES.has(type)) throw new Error(`自定义规则第 ${index + 1} 项的匹配类型无效：${type}`);
    let value = cleanString(entry.value ?? '', 253);
    if (!value) throw new Error(`自定义规则第 ${index + 1} 项缺少匹配值。`);
    if (type === 'domain_suffix' || type === 'domain') {
      const normalized = normalizeDomain(value);
      if (!normalized) throw new Error(`自定义规则第 ${index + 1} 项域名无效：${value}`);
      value = normalized;
    } else if (type === 'domain_keyword') {
      value = value.toLowerCase();
      if (/[\s,]/.test(value)) throw new Error(`自定义规则第 ${index + 1} 项关键词不能包含空格或逗号：${value}`);
    } else if (type === 'ip_cidr') {
      if (!validCidr(value)) {
        const bareIp = isIP(value);
        if (bareIp) value = `${value}/${bareIp === 4 ? 32 : 128}`;
        else throw new Error(`自定义规则第 ${index + 1} 项 IP/CIDR 无效：${value}`);
      }
    }
    let id = cleanString(entry.id ?? '', 64) || `rule-${index + 1}`;
    while (seenRuleIds.has(id)) id = `${id}-${index + 1}`;
    seenRuleIds.add(id);
    return {
      id,
      enabled: entry.enabled !== false,
      type,
      value,
      target: validTarget(entry.target),
      note: cleanString(entry.note ?? '', 120),
    };
  });

  return {
    schemaVersion: 1,
    enabled,
    defaultPolicy,
    ignoreSubscriptionRules,
    enabledSubscriptionIds,
    defaultGroupId,
    excludeInfoNodes,
    skipExhaustedSubscriptions,
    notifications,
    presets,
    rules,
    groups,
  };
}

export function compileMatcher(pattern) {
  const raw = String(pattern ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('/') && raw.endsWith('/') && raw.length > 2) {
    try {
      const regex = new RegExp(raw.slice(1, -1), 'i');
      return text => regex.test(text);
    } catch {
      return () => false;
    }
  }
  try {
    const regex = new RegExp(raw, 'i');
    return text => regex.test(text);
  } catch {
    const tokens = raw.split(/[|,，\s]+/).map(part => part.trim().toLowerCase()).filter(Boolean);
    if (!tokens.length) return null;
    return text => {
      const lower = text.toLowerCase();
      return tokens.some(token => lower.includes(token));
    };
  }
}

export class PolicyStore {
  constructor(root, options = {}) {
    this.root = root;
    this.file = path.join(root, 'manager', POLICY_FILE);
    this.write = options.write ?? writeJson;
    this.data = null;
  }
  async load(availableSubscriptionIds = []) {
    const saved = await readJson(this.file, null);
    if (!saved) {
      this.data = {
        ...createDefaultPolicy(availableSubscriptionIds),
        enabled: false,
      };
      return this.data;
    }
    this.data = normalizePolicy(saved, availableSubscriptionIds);
    return this.data;
  }
  async save(nextPolicy, availableSubscriptionIds = []) {
    const normalized = normalizePolicy(nextPolicy, availableSubscriptionIds);
    await this.write(this.file, normalized);
    this.data = normalized;
    return normalized;
  }
}
