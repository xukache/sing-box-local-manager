import { readFile, access, mkdir, writeFile, rename, rm, copyFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const rootDirectory = fileURLToPath(new URL('../../../', import.meta.url));

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export async function discover(root = rootDirectory) {
  const executable = path.join(root, 'sing-box.exe');
  const sourcePath = path.join(root, 'config.json');
  const examplePath = path.join(root, 'config.example.json');
  try { await access(executable); }
  catch { throw new Error('当前目录缺少 sing-box.exe，请先从 https://github.com/SagerNet/sing-box/releases 下载 windows-amd64 版本并解压到此目录。'); }
  try { await access(sourcePath); }
  catch {
    try { await copyFile(examplePath, sourcePath); }
    catch {}
  }
  let source;
  try { source = JSON.parse((await readFile(sourcePath, 'utf8')).replace(/^\uFEFF/, '')); }
  catch { throw new Error('config.json 无法读取，或不是有效的 JSON。'); }
  return configuration(source, { executable, sourcePath });
}

export function configuration(source, { executable = '', sourcePath = '' } = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source) || !Array.isArray(source.inbounds) || !Array.isArray(source.outbounds)) throw new Error('配置必须包含有效的 inbounds 和 outbounds。');
  if (source.inbounds?.some(item => item.type === 'tun')) throw new Error('普通用户管理器不支持 TUN，请先移除 TUN 入站。');
  const inbounds = (source.inbounds ?? []).filter(item => ['mixed', 'socks', 'http'].includes(item.type));
  if (!inbounds.length || inbounds.some(item => item.listen !== '127.0.0.1' || !Number.isInteger(item.listen_port) || item.listen_port < 1 || item.listen_port > 65535)) {
    throw new Error('本地代理入站必须使用 127.0.0.1 和有效端口。');
  }
  const mixed = inbounds.find(item => item.type === 'mixed') ?? inbounds.find(item => item.type === 'http');
  if (!mixed) throw new Error('配置需要 mixed 或 http 入站，用于系统代理。');
  const controller = source.experimental?.clash_api?.external_controller;
  const match = /^127\.0\.0\.1:(\d+)$/.exec(controller ?? '');
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535) throw new Error('Clash API 必须监听 127.0.0.1 的有效端口。');
  const outbounds = source.outbounds ?? [];
  const groups = outbounds.filter(item => item.type === 'selector' && item.tag !== 'speedtest-probe').map(item => ({ name: item.tag, members: item.outbounds ?? [], default: item.default }));
  if (!groups.length) throw new Error('配置中没有可供选择节点的 selector 组。');
  const selector = groups.find(item => item.name === source.route?.final) ?? groups[0];
  const nodes = outbounds.filter(item => !['direct', 'block', 'selector', 'urltest'].includes(item.type)).map(item => ({ name: item.tag, type: item.type }));
  const automatic = outbounds.filter(item => item.type === 'urltest').map(item => item.tag);
  return {
    source, executable, sourcePath,
    metadata: {
      configName: path.basename(sourcePath) || 'config.json', configPath: sourcePath, executablePath: executable,
      controllerPort: Number(match[1]),
      inbounds: inbounds.map(item => ({ type: item.type, port: item.listen_port, tag: item.tag })),
      httpPort: mixed.listen_port,
      socksPort: inbounds.find(item => item.type === 'socks')?.listen_port ?? (mixed.type === 'mixed' ? mixed.listen_port : null),
      selector: selector.name, members: selector.members, groups, automatic, nodes,
      defaultSystemProxy: Boolean(mixed.set_system_proxy),
    },
  };
}

export function runtimeConfig(source, root, secret, options = {}) {
  const config = structuredClone(source);
  for (const inbound of config.inbounds) {
    if ('set_system_proxy' in inbound) inbound.set_system_proxy = false;
  }
  // A dedicated local inbound sends subscription downloads through the selected node,
  // so provider domains blocked on the local network still work before they are known to the rules.
  const selector = (config.outbounds ?? []).find(item => item.type === 'selector' && item.tag !== 'speedtest-probe')?.tag;
  const injectedRules = [];
  if (options.subscriptionPort && selector) {
    config.inbounds.push({ type: 'mixed', tag: 'subscription-in', listen: '127.0.0.1', listen_port: options.subscriptionPort });
    injectedRules.push({ inbound: ['subscription-in'], action: 'route', outbound: selector });
  }
  if (options.speedtestPort && (config.outbounds ?? []).some(item => item.tag === 'speedtest-probe')) {
    config.inbounds.push({ type: 'mixed', tag: 'speedtest-in', listen: '127.0.0.1', listen_port: options.speedtestPort });
    injectedRules.push({ inbound: ['speedtest-in'], action: 'route', outbound: 'speedtest-probe' });
  }
  if (injectedRules.length) {
    config.route.rules = [...injectedRules, ...(config.route.rules ?? [])];
  }
  config.experimental.clash_api.secret = secret;
  // Keep the existing cache location independent of the generated config's directory.
  if (config.experimental.cache_file?.enabled) {
    config.experimental.cache_file.path = path.resolve(root, config.experimental.cache_file.path ?? 'cache.db');
  }
  config.log = { ...config.log, level: 'info', disabled: false };
  return config;
}

export function createRedactor(source, additional = []) {
  const secrets = new Set();
  for (const entry of additional) if (typeof entry === 'string' && entry.length >= 4) secrets.add(entry);
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (/password|uuid|private_key|public_key|secret|token/i.test(key) && typeof entry === 'string' && entry.length >= 4) secrets.add(entry);
      else visit(entry);
    }
  }
  visit(source);
  return text => {
    let result = String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
    for (const secret of secrets) result = result.split(secret).join('[REDACTED]');
    return result.replace(/https?:\/\/[^\s"'<>]+/gi, value => {
      try { const url = new URL(value); return url.username || url.password || url.search || url.hash ? `${url.protocol}//${url.host}/[REDACTED]` : value; }
      catch { return '[REDACTED URL]'; }
    });
  };
}
