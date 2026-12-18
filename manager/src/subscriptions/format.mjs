import { parseDocument } from 'yaml';
import { translateClash } from './clash-format.mjs';

export const maxSubscriptionBytes = 5 * 1024 * 1024;
const special = new Set(['direct', 'block', 'selector', 'urltest']);

export function validateOutbounds(outbounds) {
  if (!Array.isArray(outbounds) || !outbounds.length || outbounds.length > 10000) throw new Error('订阅没有有效节点，或节点数超过限制。');
  const tags = new Set();
  for (const item of outbounds) {
    if (!item || typeof item !== 'object' || typeof item.type !== 'string' || typeof item.tag !== 'string' || !item.tag.trim() || item.tag.length > 300 || tags.has(item.tag)) throw new Error('节点名称无效或重复。');
    tags.add(item.tag);
  }
  const nodes = outbounds.filter(item => !special.has(item.type));
  if (!nodes.length) throw new Error('订阅没有可用代理节点。');
  const byTag = new Map(outbounds.map(item => [item.tag, item]));
  for (const item of outbounds) {
    if (!Array.isArray(item.outbounds ?? [])) throw new Error('订阅分组成员必须是列表。');
    const references = [...(item.outbounds ?? []), ...(item.detour ? [item.detour] : [])];
    if (!Array.isArray(item.outbounds ?? []) || references.some(name => !tags.has(name))) throw new Error('订阅分组或 detour 引用了不存在的节点。');
    if (item.default && !(item.outbounds ?? []).includes(item.default)) throw new Error('分组默认节点不在成员中。');
  }
  const visited = new Set();
  const visit = (name, stack = new Set()) => {
    if (stack.has(name)) throw new Error('订阅的出站依赖存在循环。');
    if (stack.size > 256) throw new Error('订阅的出站依赖层级过深。');
    if (visited.has(name)) return;
    const item = byTag.get(name);
    for (const next of [...(item.outbounds ?? []), ...(item.detour ? [item.detour] : [])]) visit(next, new Set([...stack, name]));
    visited.add(name);
  };
  for (const item of outbounds) visit(item.tag);
  return nodes;
}

export async function parseSubscription(content) {
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content) > maxSubscriptionBytes) throw new Error('订阅内容为空或超过 5 MiB。');
  let document;
  try {
    const parsed = parseDocument(content.replace(/^\uFEFF/, ''), { uniqueKeys: true });
    if (parsed.errors.length) throw new Error();
    document = parsed.toJS({ maxAliasCount: 100 });
  } catch { throw new Error('订阅不是有效的 JSON/YAML。'); }
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('不支持该订阅格式，请使用 sing-box JSON 或 Clash YAML。');
  if (Array.isArray(document.outbounds)) {
    validateOutbounds(document.outbounds);
    return { format: 'sing-box', outbounds: structuredClone(document.outbounds) };
  }
  if (!Array.isArray(document.proxies) || !document.proxies.length) throw new Error('不支持该订阅格式，或订阅没有可用节点。');
  const translated = translateClash(document);
  validateOutbounds(translated.outbounds);
  return translated;
}
