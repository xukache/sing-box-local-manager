import { isIP } from 'node:net';

const fail = field => { throw new Error(`Clash 不支持或无法保真转换的选项：${field}`); };
const own = (value, key) => Object.hasOwn(value, key);
function fields(value, allowed, at) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(at);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${at}.${key}`);
}
function string(value, at) {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value)) fail(at);
  return value;
}
function integer(value, at, min = 0, max = 65535) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(at);
  return value;
}
function boolean(value, at) { if (typeof value !== 'boolean') fail(at); return value; }
function list(value, at) {
  if (!Array.isArray(value) || !value.length) fail(at);
  return value.map((entry, index) => string(entry, `${at}[${index}]`));
}

function tls(node, at) {
  const enabled = node.type !== 'ss' && (node.type !== 'vless' || node.tls === true);
  if (own(node, 'tls')) boolean(node.tls, `${at}.tls`);
  const tlsFields = ['sni', 'servername', 'skip-cert-verify', 'alpn', 'client-fingerprint', 'reality-opts'];
  if (!enabled && tlsFields.some(key => own(node, key))) fail(`${at}.tls`);
  if (!enabled) return undefined;
  const result = { enabled: true };
  if (own(node, 'sni') && own(node, 'servername') && node.sni !== node.servername) fail(`${at}.servername`);
  if (own(node, 'sni') || own(node, 'servername')) result.server_name = string(node.sni ?? node.servername, `${at}.sni/servername`);
  if (own(node, 'skip-cert-verify')) result.insecure = boolean(node['skip-cert-verify'], `${at}.skip-cert-verify`);
  if (own(node, 'alpn')) result.alpn = list(node.alpn, `${at}.alpn`);
  if (own(node, 'client-fingerprint')) result.utls = { enabled: true, fingerprint: string(node['client-fingerprint'], `${at}.client-fingerprint`) };
  if (own(node, 'reality-opts')) {
    const value = node['reality-opts'];
    fields(value, ['public-key', 'short-id'], `${at}.reality-opts`);
    const publicKey = string(value['public-key'], `${at}.reality-opts.public-key`);
    if (!/^[A-Za-z0-9_-]{43}$/.test(publicKey)) fail(`${at}.reality-opts.public-key`);
    const shortId = value['short-id'] ?? '';
    if (typeof shortId !== 'string' || !/^(?:[a-fA-F0-9]{2}){0,8}$/.test(shortId)) fail(`${at}.reality-opts.short-id`);
    if (result.insecure) fail(`${at}.skip-cert-verify`);
    result.reality = { enabled: true, public_key: publicKey, short_id: shortId };
  }
  return result;
}

function transport(node, at) {
  if (!own(node, 'network') && !own(node, 'ws-opts') && !own(node, 'grpc-opts')) return undefined;
  const network = node.network ?? 'tcp';
  if (!['tcp', 'ws', 'grpc'].includes(network)) fail(`${at}.network`);
  if (own(node, 'ws-opts') && network !== 'ws') fail(`${at}.ws-opts`);
  if (own(node, 'grpc-opts') && network !== 'grpc') fail(`${at}.grpc-opts`);
  if (network === 'tcp') return undefined;
  const result = { type: network };
  if (network === 'ws') {
    const value = node['ws-opts'] ?? {};
    fields(value, ['path', 'headers', 'max-early-data', 'early-data-header-name'], `${at}.ws-opts`);
    if (own(value, 'path')) result.path = string(value.path, `${at}.ws-opts.path`);
    if (own(value, 'headers')) {
      if (!value.headers || typeof value.headers !== 'object' || Array.isArray(value.headers)) fail(`${at}.ws-opts.headers`);
      result.headers = Object.create(null);
      for (const [name, entry] of Object.entries(value.headers)) {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) fail(`${at}.ws-opts.headers`);
        result.headers[name] = string(entry, `${at}.ws-opts.headers.${name}`);
      }
    }
    if (own(value, 'max-early-data')) result.max_early_data = integer(value['max-early-data'], `${at}.ws-opts.max-early-data`, 0, 1048576);
    if (own(value, 'early-data-header-name')) result.early_data_header_name = string(value['early-data-header-name'], `${at}.ws-opts.early-data-header-name`);
  } else {
    fields(node['grpc-opts'] ?? {}, ['grpc-service-name'], `${at}.grpc-opts`);
    if (own(node['grpc-opts'] ?? {}, 'grpc-service-name')) result.service_name = string(node['grpc-opts']['grpc-service-name'], `${at}.grpc-opts.grpc-service-name`);
  }
  return result;
}

function plugin(node, at, result) {
  if (!own(node, 'plugin')) { if (own(node, 'plugin-opts')) fail(`${at}.plugin-opts`); return; }
  const value = node['plugin-opts'] ?? {};
  const options = [];
  const option = (key, target = key) => {
    if (!own(value, key)) return;
    const entry = string(value[key], `${at}.plugin-opts.${key}`);
    if (/[;=]/.test(entry)) fail(`${at}.plugin-opts.${key}`);
    options.push(`${target}=${entry}`);
  };
  if (node.plugin === 'obfs') {
    fields(value, ['mode', 'host'], `${at}.plugin-opts`);
    if (!['http', 'tls'].includes(value.mode)) fail(`${at}.plugin-opts.mode`);
    string(value.host, `${at}.plugin-opts.host`);
    result.plugin = 'obfs-local'; option('mode', 'obfs'); option('host', 'obfs-host');
  } else if (node.plugin === 'v2ray-plugin') {
    fields(value, ['mode', 'host', 'path', 'tls', 'mux'], `${at}.plugin-opts`);
    if (value.mode !== 'websocket') fail(`${at}.plugin-opts.mode`);
    string(value.host, `${at}.plugin-opts.host`);
    string(value.path, `${at}.plugin-opts.path`);
    boolean(value.mux, `${at}.plugin-opts.mux`);
    result.plugin = 'v2ray-plugin'; options.push('mode=websocket'); option('host'); option('path');
    for (const key of ['tls', 'mux']) if (own(value, key)) {
      const enabled = boolean(value[key], `${at}.plugin-opts.${key}`);
      if (key === 'mux') options.push(`mux=${enabled ? '1' : '0'}`);
      else if (enabled) options.push(key);
    }
  } else fail(`${at}.plugin`);
  result.plugin_opts = options.join(';');
}

function node(value, index) {
  const at = `proxies[${index}]`;
  const types = { ss: 'shadowsocks', trojan: 'trojan', vless: 'vless', hysteria2: 'hysteria2', anytls: 'anytls' };
  if (!value || !own(types, value.type)) throw new Error(`订阅含暂不支持的协议：${at}.type`);
  const common = ['name', 'type', 'server', 'port', 'udp', ...(value.type === 'hysteria2' ? [] : ['tfo'])];
  const tlsKeys = ['sni', 'servername', 'skip-cert-verify', 'alpn', 'client-fingerprint'];
  const transportKeys = ['network', 'ws-opts', 'grpc-opts'];
  const specific = {
    ss: ['cipher', 'password', 'plugin', 'plugin-opts'],
    trojan: ['password', ...tlsKeys, ...transportKeys],
    vless: ['uuid', 'flow', 'packet-encoding', 'tls', ...tlsKeys, 'reality-opts', ...transportKeys],
    hysteria2: ['password', ...tlsKeys.filter(key => key !== 'client-fingerprint'), 'up', 'down', 'obfs', 'obfs-password', 'ports', 'hop-interval'],
    anytls: ['password', ...tlsKeys, 'idle-session-check-interval', 'idle-session-timeout', 'min-idle-session'],
  };
  fields(value, [...common, ...specific[value.type]], at);
  const result = { type: types[value.type], tag: string(value.name, `${at}.name`), server: string(value.server, `${at}.server`), server_port: integer(value.port, `${at}.port`, 1) };
  if (result.tag.length > 300 || result.server.length > 253 || /\s/.test(result.server)) fail(`${at}.name/server`);
  if (['DIRECT', 'REJECT'].includes(result.tag)) fail(`${at}.name`);
  if (own(value, 'udp') && boolean(value.udp, `${at}.udp`) !== true) fail(`${at}.udp`);
  if (own(value, 'tfo')) result.tcp_fast_open = boolean(value.tfo, `${at}.tfo`);
  if (value.type === 'vless') {
    result.uuid = string(value.uuid, `${at}.uuid`);
    if (own(value, 'flow')) { if (value.flow !== 'xtls-rprx-vision') fail(`${at}.flow`); result.flow = value.flow; }
    if (own(value, 'packet-encoding')) { if (!['xudp', 'packetaddr'].includes(value['packet-encoding'])) fail(`${at}.packet-encoding`); result.packet_encoding = value['packet-encoding']; }
  } else result.password = string(value.password, `${at}.password`);
  if (value.type === 'ss') { result.method = string(value.cipher, `${at}.cipher`); plugin(value, at, result); }
  const security = tls(value, at);
  if (security) result.tls = security;
  const wire = transport(value, at);
  if (wire) result.transport = wire;
  if (value.flow && (!security || wire)) fail(`${at}.flow`);
  if (value.type === 'hysteria2') {
    for (const key of ['up', 'down']) if (own(value, key)) result[`${key}_mbps`] = integer(value[key], `${at}.${key}`, 1, 1000000);
    // hop-interval only matters together with a port range; ignore it otherwise.
    if (own(value, 'ports')) {
      const raw = typeof value.ports === 'number' ? String(value.ports) : string(value.ports, `${at}.ports`);
      result.server_ports = raw.split(',').map(part => part.trim()).map(part => {
        const match = /^(\d+)(?:-(\d+))?$/.exec(part);
        if (!match) fail(`${at}.ports`);
        const start = integer(Number(match[1]), `${at}.ports`, 1);
        const end = match[2] === undefined ? start : integer(Number(match[2]), `${at}.ports`, 1);
        if (end < start) fail(`${at}.ports`);
        return `${start}:${end}`;
      });
      if (own(value, 'hop-interval')) result.hop_interval = `${integer(value['hop-interval'], `${at}.hop-interval`, 1, 86400)}s`;
    }
    if (own(value, 'obfs') || own(value, 'obfs-password')) {
      if (value.obfs !== 'salamander') fail(`${at}.obfs`);
      result.obfs = { type: 'salamander', password: string(value['obfs-password'], `${at}.obfs-password`) };
    }
  }
  if (value.type === 'anytls') for (const [key, target] of [['idle-session-check-interval', 'idle_session_check_interval'], ['idle-session-timeout', 'idle_session_timeout'], ['min-idle-session', 'min_idle_session']]) {
    if (own(value, key)) result[target] = key === 'min-idle-session' ? integer(value[key], `${at}.${key}`, 0, 10000) : `${integer(value[key], `${at}.${key}`, 1, 86400)}s`;
  }
  return result;
}

function groups(values) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > 10000) fail('proxy-groups');
  return values.map((value, index) => {
    const at = `proxy-groups[${index}]`;
    fields(value, ['name', 'type', 'proxies', 'default', 'url', 'interval', 'tolerance'], at);
    if (!['select', 'url-test'].includes(value.type)) fail(`${at}.type`);
    const members = list(value.proxies, `${at}.proxies`);
    if (members.includes('REJECT') || new Set(members).size !== members.length) fail(`${at}.proxies`);
    const tag = string(value.name, `${at}.name`);
    if (['DIRECT', 'REJECT'].includes(tag)) fail(`${at}.name`);
    const result = { type: value.type === 'select' ? 'selector' : 'urltest', tag, outbounds: members };
    if (value.type === 'select') {
      if (['url', 'interval', 'tolerance'].some(key => own(value, key))) fail(`${at}.url/interval/tolerance`);
      result.default = value.default === undefined ? members[0] : string(value.default, `${at}.default`);
      if (!members.includes(result.default)) fail(`${at}.default`);
    } else {
      if (own(value, 'default')) fail(`${at}.default`);
      let url;
      try { url = new URL(value.url); } catch { fail(`${at}.url`); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(`${at}.url`);
      result.url = url.href;
      result.interval = `${integer(value.interval, `${at}.interval`, 1, 86400)}s`;
      if (own(value, 'tolerance')) result.tolerance = integer(value.tolerance, `${at}.tolerance`, 0, 65535);
    }
    return result;
  });
}

function target(value, at, tags) {
  if (value === 'REJECT') return { action: 'reject' };
  if (value !== 'DIRECT' && !tags.has(value)) fail(`${at}.target`);
  return { action: 'route', outbound: value };
}

function cidr(value, at) {
  const [address, prefix, ...rest] = value.split('/');
  const family = isIP(address);
  if (!family || rest.length || prefix === undefined || !/^\d+$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)) fail(at);
  return value;
}
function routes(values, tags) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > 20000) fail('rules');
  const keys = { DOMAIN: 'domain', 'DOMAIN-SUFFIX': 'domain_suffix', 'DOMAIN-KEYWORD': 'domain_keyword', 'IP-CIDR': 'ip_cidr', 'IP-CIDR6': 'ip_cidr', 'SRC-IP-CIDR': 'source_ip_cidr', 'DST-PORT': 'port', 'SRC-PORT': 'source_port', NETWORK: 'network', 'PROCESS-NAME': 'process_name', 'PROCESS-PATH': 'process_path' };
  return values.map((value, index) => {
    const at = `rules[${index}]`;
    const parts = string(value, at).split(',').map(part => part.trim());
    const [kind, match, destination, flag] = parts;
    if (kind === 'MATCH') {
      if (parts.length !== 2 || index !== values.length - 1) fail(`${at}.MATCH`);
      return target(match, at, tags);
    }
    if (!own(keys, kind) || parts.length < 3 || parts.length > 4) fail(`${at}.${kind}`);
    if (flag !== undefined) fail(`${at}.${flag === 'no-resolve' ? 'no-resolve' : 'flag'}`);
    let entry = string(match, `${at}.match`);
    if (kind.includes('CIDR')) { cidr(entry, `${at}.match`); if (kind === 'IP-CIDR6' && isIP(entry.split('/')[0]) !== 6) fail(`${at}.match`); }
    if (kind.includes('PORT')) { if (!/^\d+$/.test(entry)) fail(`${at}.port`); entry = integer(Number(entry), `${at}.port`, 1); }
    if (kind === 'NETWORK' && !['tcp', 'udp'].includes(entry)) fail(`${at}.network`);
    // Clash *.example policies differ from suffix rules; route suffixes are literal domain suffixes.
    if (kind.startsWith('DOMAIN') && /[\s*+#]/.test(entry)) fail(`${at}.match`);
    const result = { [keys[kind]]: entry, ...target(destination, at, tags) };
    return result;
  });
}

function endpoint(value, at, tags, bootstrap = false) {
  const raw = string(value, at);
  let url;
  try { url = new URL(raw.includes('://') ? raw : `udp://${raw}`); } catch { fail(at); }
  if (!['udp:', 'tcp:', 'tls:', 'https:'].includes(url.protocol) || url.username || url.password || url.search) fail(at);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || (bootstrap && (!isIP(host) || url.hash))) fail(at);
  if (url.protocol !== 'https:' && url.pathname && url.pathname !== '/') fail(at);
  const result = { type: url.protocol.slice(0, -1), server: host };
  if (url.port) result.server_port = integer(Number(url.port), at, 1);
  if (url.protocol === 'https:') result.path = url.pathname === '/' ? '/dns-query' : url.pathname;
  if (url.hash) {
    let outbound;
    try { outbound = decodeURIComponent(url.hash.slice(1)); } catch { fail(at); }
    if (outbound === 'REJECT' || (outbound !== 'DIRECT' && !tags.has(outbound))) fail(`${at}.outbound`);
    result.detour = outbound;
  }
  return result;
}

function dns(value, tags) {
  if (value === undefined) return undefined;
  fields(value, ['enable', 'ipv6', 'enhanced-mode', 'nameserver', 'default-nameserver', 'nameserver-policy', 'respect-rules'], 'dns');
  if (own(value, 'enable') && boolean(value.enable, 'dns.enable') !== true) fail('dns.enable');
  if (own(value, 'enhanced-mode') && value['enhanced-mode'] !== 'redir-host') fail('dns.enhanced-mode');
  if (own(value, 'respect-rules') && boolean(value['respect-rules'], 'dns.respect-rules')) fail('dns.respect-rules');
  const servers = [];
  const add = (entries, at, bootstrap = false) => {
    const pool = typeof entries === 'string' ? [entries] : list(entries, at);
    if (pool.length !== 1) fail(`${at}.resolver-pool`);
    const server = endpoint(pool[0], at, tags, bootstrap);
    server.tag = `subscription-dns-${servers.length}`;
    servers.push(server);
    return server.tag;
  };
  const bootstrap = own(value, 'default-nameserver') ? add(value['default-nameserver'], 'dns.default-nameserver', true) : undefined;
  const final = add(value.nameserver, 'dns.nameserver');
  const policies = new Map();
  if (own(value, 'nameserver-policy')) {
    fields(value['nameserver-policy'], Object.keys(value['nameserver-policy'] ?? {}), 'dns.nameserver-policy');
    for (const [pattern, entry] of Object.entries(value['nameserver-policy'])) {
      const at = `dns.nameserver-policy.${pattern}`;
      const name = pattern.replace(/^(\+|\*)\./, '').toLowerCase();
      const labels = name.split('.');
      if (name.length > 253 || labels.some(label => label.length > 63 || !/^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/.test(label))) fail(at);
      const server = add(entry, at);
      const put = (kind, match, rank, depth) => policies.set(`${kind}:${name}`, { match, server, rank, depth });
      // Clash's restricted domain trie: literal > one-label wildcard > suffix.
      // +. expands to exact and suffix terminals; later inserts replace the same terminal.
      if (pattern.startsWith('*.')) put('wildcard', { domain_regex: `^[^.]+\\.${name.replaceAll('.', '\\.')}$` }, 1, labels.length + 1);
      else {
        put('exact', { domain: name }, 2, labels.length);
        if (pattern.startsWith('+.')) put('suffix', { domain_suffix: `.${name}` }, 0, labels.length);
      }
    }
  }
  const rules = [...policies.values()].sort((a, b) => b.depth - a.depth || b.rank - a.rank).map(({ match, server }) => ({ ...match, server }));
  for (const server of servers) if (!isIP(server.server)) {
    if (!bootstrap) fail('dns.default-nameserver');
    server.domain_resolver = bootstrap;
  }
  const strategy = own(value, 'ipv6') && !boolean(value.ipv6, 'dns.ipv6') ? 'ipv4_only' : 'prefer_ipv4';
  return { servers, rules, final, strategy };
}

export function translateClash(document) {
  fields(document, ['proxies', 'proxy-groups', 'rules', 'dns'], 'Clash');
  if (!Array.isArray(document.proxies) || !document.proxies.length || document.proxies.length > 10000) fail('proxies');
  const nodes = document.proxies.map(node);
  const selections = groups(document['proxy-groups']);
  const outbounds = [{ type: 'direct', tag: 'DIRECT' }, ...selections, ...nodes];
  const tags = new Set(outbounds.map(item => item.tag));
  return { format: 'clash', outbounds, primary: selections.find(item => item.type === 'selector')?.tag, groups: selections.map(item => item.tag), routeRules: routes(document.rules, tags), dns: dns(document.dns, tags) };
}
