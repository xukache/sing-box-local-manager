import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ProxyAgent, fetch as proxyFetch } from 'undici';
import { maxSubscriptionBytes } from './format.mjs';

export function subscriptionURL(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 HTTP/HTTPS 订阅地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || String(value).length > 8192) throw new Error('订阅地址协议或格式不受支持。');
  url.hash = '';
  return url.href;
}

function publicIPv4(address) {
  const parts = address.split('.').map(Number);
  const [a, b, c] = parts;
  if (parts.length !== 4 || parts.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && [0, 168].includes(b)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && [18, 19, 51].includes(b)) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function publicIPv6(address) {
  const value = address.toLowerCase();
  if (value.startsWith('::ffff:')) return publicIPv4(value.slice(7));
  return /^[23][0-9a-f]{3}:/.test(value);
}

export function assertSubscriptionHostname(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('订阅地址必须使用公开网络域名。');
  if (isIP(host) === 4 && !publicIPv4(host)) throw new Error('订阅地址不能指向本机或内网地址。');
  if (isIP(host) === 6 && !publicIPv6(host)) throw new Error('订阅地址不能指向本机或内网地址。');
}

export async function assertPublicSubscriptionHost(hostname, resolve = lookup) {
  assertSubscriptionHostname(hostname);
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  let addresses;
  if (isIP(host) === 4) addresses = [{ address: host, family: 4 }];
  else if (isIP(host) === 6) addresses = [{ address: host, family: 6 }];
  else {
    const transientCodes = new Set(['EAI_AGAIN', 'ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED', 'ECONNRESET']);
    for (let attempt = 0; ; attempt++) {
      try { addresses = await resolve(host, { all: true, verbatim: true }); break; }
      catch (error) {
        const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,24}$/.test(error.code) ? error.code : 'DNS_ERROR';
        if (attempt === 0 && transientCodes.has(code)) {
          await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
          continue;
        }
        throw new Error(`订阅域名无法解析（${code}），请检查 DNS 后重试。`);
      }
    }
  }
  if (!addresses.length || addresses.some(({ address, family }) => family === 4 ? !publicIPv4(address) : !publicIPv6(address))) {
    throw new Error('订阅地址在本机解析到非公开网络，请先启动代理后再导入，或检查 DNS。');
  }
}

export async function downloadSubscription(value, options = {}) {
  let url = subscriptionURL(value);
  const signal = AbortSignal.timeout(options.timeout ?? 20000);
  const direct = options.fetch ?? fetch;
  const validate = options.validateHost ?? assertPublicSubscriptionHost;
  // Provider domains blocked on the local network are only reachable through the running proxy.
  const dispatcher = options.proxy ? new ProxyAgent(options.proxy) : null;
  let proxied = Boolean(dispatcher);
  const send = async (target, init) => {
    if (proxied) {
      try { return await proxyFetch(target, { ...init, dispatcher }); }
      catch (error) {
        if (signal.aborted) throw error;
        proxied = false;
        await validate(new URL(target).hostname);
      }
    }
    return direct(target, init);
  };
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      // The proxy resolves the host on the node side, so local DNS poisoning must not block it.
      if (proxied) assertSubscriptionHostname(new URL(url).hostname);
      else await validate(new URL(url).hostname);
      // Some providers serve a reduced node set to the generic `clash` UA.
      const response = await send(url, { redirect: 'manual', signal, headers: { 'User-Agent': 'ClashMetaForAndroid/2.11.1.Meta', Accept: 'application/yaml, application/json, text/plain, */*' } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || redirects === 5) throw new Error('订阅重定向次数过多或地址无效。');
        url = subscriptionURL(new URL(location, url).href);
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw new Error(`订阅服务返回 HTTP ${response.status}。`); }
      if (options.headersOnly) {
        // Usage refresh only needs `subscription-userinfo`; skip the node list body.
        await response.body?.cancel().catch(() => {});
        return { content: '', userinfo: response.headers.get('subscription-userinfo') };
      }
      const limit = options.maxBytes ?? maxSubscriptionBytes;
      if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('订阅内容超过大小限制。'); }
      const chunks = []; let size = 0;
      if (!response.body) throw new Error('订阅服务没有返回内容。');
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > limit) throw new Error('订阅内容超过大小限制。');
        chunks.push(Buffer.from(chunk));
      }
      return { content: Buffer.concat(chunks).toString('utf8'), userinfo: response.headers.get('subscription-userinfo') };
    }
  } catch (error) {
    if (signal.aborted && options.retry !== false) return downloadSubscription(value, { ...options, retry: false });
    if (signal.aborted) throw new Error('订阅请求超时，请稍后重试。');
      if (/^订阅/.test(error.message) || /^订阅域名/.test(error.message) || /^订阅地址解析/.test(error.message)) throw error;
    const code = error?.cause?.code ?? error?.code;
    const suffix = typeof code === 'string' && /^[A-Z0-9_]{1,24}$/.test(code) ? `（${code}）` : '';
    throw new Error(`订阅获取失败${suffix}，请检查网络和地址。`);
  } finally {
    if (dispatcher) await dispatcher.close().catch(() => {});
  }
}
