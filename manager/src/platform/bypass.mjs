import path from 'node:path';
import { domainToASCII } from 'node:url';
import { readJson } from '../core/config.mjs';

export async function loadBrowserBypass(root) {
  const config = await readJson(path.join(root, 'manager', 'browser-bypass.json'), { domains: [] });
  if (!config || !Array.isArray(config.domains)) throw new Error('browser-bypass.json 需要包含 domains 数组。');
  return normalizeBypassDomains(config.domains).join(';');
}

export function normalizeBypassDomains(entries) {
  if (!Array.isArray(entries) || entries.length > 200) throw new Error('直连域名须为数组，最多 200 项。');
  const domains = entries.map(entry => {
    if (typeof entry !== 'string') throw new Error('浏览器跳过列表中的域名必须是字符串。');
    const value = entry.trim().toLowerCase();
    const wildcard = value.startsWith('*.');
    const candidate = wildcard ? value.slice(2) : value;
    const hostname = /[\s/:;\\?#@%]/.test(candidate) ? '' : domainToASCII(candidate);
    if (!hostname || hostname.length > 253 || !hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw new Error('浏览器跳过列表包含无效域名，请只填写域名或 *.example.com，不含 https://、端口或路径。');
    }
    return (wildcard ? '*.' : '') + hostname;
  });
  return [...new Set(domains)];
}
