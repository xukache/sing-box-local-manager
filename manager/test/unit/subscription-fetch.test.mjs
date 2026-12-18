import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { downloadSubscription, subscriptionURL, assertPublicSubscriptionHost, assertSubscriptionHostname } from '../../src/subscriptions/fetch.mjs';
import { parseUsage } from '../../src/subscriptions/usage.mjs';

test('subscription download bounds actual bytes, redirects and sanitizes errors', async () => {
  assert.throws(() => subscriptionURL('file:///secret'));
  assert.throws(() => subscriptionURL('https://user:password@example.com'));
  let requests = 0;
  let agent = '';
  const fake = async (_url, options) => { agent = options.headers['User-Agent']; return ++requests === 1 ? new Response(null, { status: 302, headers: { location: '/new?token=fixture' } }) : new Response('nodes', { headers: { 'subscription-userinfo': 'upload=1; download=2; total=10' } }); };
  const result = await downloadSubscription('https://provider.invalid/?token=secret', { fetch: fake, validateHost: async () => {} });
  assert.equal(result.content, 'nodes'); assert.equal(parseUsage(result.userinfo).remaining, 7);
  assert.match(agent, /^ClashMeta/);
  await assert.rejects(downloadSubscription('https://provider.invalid', { fetch: async () => new Response('too large'), validateHost: async () => {}, maxBytes: 2 }), /大小限制/);
  await assert.rejects(downloadSubscription('https://provider.invalid', { fetch: async () => new Response(null, { status: 302, headers: { location: '/' } }), validateHost: async () => {} }), /重定向/);
  await assert.rejects(downloadSubscription('https://provider.invalid/?token=secret', { fetch: async () => { throw new Error('https://provider.invalid/?token=secret'); }, validateHost: async () => {} }), error => !error.message.includes('secret'));
  await assert.rejects(assertPublicSubscriptionHost('127.0.0.1'));
  await assert.rejects(assertPublicSubscriptionHost('localhost'));
  await assert.rejects(assertPublicSubscriptionHost('provider.invalid', async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]));
});
test('subscription DNS retries transient resolver failures and preserves only a safe error code', async () => {
  let calls = 0;
  await assertPublicSubscriptionHost('provider.invalid', async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error('temporary lookup failure'), { code: 'EAI_AGAIN' });
    return [{ address: '8.8.8.8', family: 4 }];
  });
  assert.equal(calls, 2);
  await assert.rejects(assertPublicSubscriptionHost('provider.invalid', async () => {
    throw Object.assign(new Error('NXDOMAIN provider.invalid'), { code: 'ENOTFOUND' });
  }), error => error.message.includes('ENOTFOUND') && !error.message.includes('provider.invalid'));
});
test('usage-only download skips the body and a timeout is retried once', async () => {
  let pulled = 0;
  const stream = new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new TextEncoder().encode('body')); } }, { highWaterMark: 0 });
  const headersOnly = await downloadSubscription('https://provider.invalid', {
    fetch: async () => new Response(stream, { headers: { 'subscription-userinfo': 'upload=0;download=0;total=10' } }),
    validateHost: async () => {}, headersOnly: true,
  });
  assert.equal(headersOnly.content, '');
  assert.equal(pulled, 0);
  assert.equal(parseUsage(headersOnly.userinfo).total, 10);

  let calls = 0;
  const flaky = (url, init) => new Promise((resolve, reject) => {
    calls++;
    if (calls === 1) init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    else resolve(new Response('retried', { headers: { 'subscription-userinfo': 'upload=0;download=0;total=1' } }));
  });
  const retried = await downloadSubscription('https://provider.invalid', { fetch: flaky, validateHost: async () => {}, timeout: 20 });
  assert.equal(calls, 2);
  assert.equal(retried.content, 'retried');
});
test('subscription download uses the local proxy and falls back to a direct request', async () => {
  let seen = '';
  const proxy = http.createServer((request, response) => {
    seen = `${request.method} ${request.url}`;
    response.writeHead(200, { 'subscription-userinfo': 'upload=0;download=0;total=1' });
    response.end('proxied');
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const result = await downloadSubscription('http://provider.invalid/sub?token=fixture', {
      proxy: `http://127.0.0.1:${proxy.address().port}`,
      validateHost: async () => { throw new Error('本地 DNS 不应参与代理下载'); },
    });
    assert.equal(result.content, 'proxied');
    assert.equal(seen, 'GET http://provider.invalid/sub?token=fixture');
  } finally { await new Promise(resolve => proxy.close(resolve)); }

  const closed = http.createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const deadPort = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const fallback = await downloadSubscription('http://provider.invalid/sub', { proxy: `http://127.0.0.1:${deadPort}`, fetch: async () => new Response('direct'), validateHost: async () => {} });
  assert.equal(fallback.content, 'direct');

  assert.throws(() => assertSubscriptionHostname('127.0.0.1'), /内网/);
  assert.throws(() => assertSubscriptionHostname('192.168.1.10'), /内网/);
  assert.throws(() => assertSubscriptionHostname('localhost'), /公开网络/);
  assert.doesNotThrow(() => assertSubscriptionHostname('provider.invalid'));
  assert.doesNotThrow(() => assertSubscriptionHostname('8.8.8.8'));
});
test('usage distinguishes absent, invalid, unlimited and exhausted balances', () => {
  assert.equal(parseUsage(null).status, 'unavailable');
  assert.equal(parseUsage('upload=0;download=0;total=100').remaining, 100);
  assert.equal(parseUsage('upload=50;download=80;total=100').used, 130);
  assert.equal(parseUsage('upload=50;download=80;total=100').remaining, 0);
  assert.equal(parseUsage('upload=0;download=0;total=0').status, 'unlimited');
  for (const header of ['upload=-1;download=0;total=5', 'upload=NaN;download=0;total=5', 'upload=1;upload=2;download=0;total=5', 'upload=99999999999999999999;download=0;total=5']) assert.equal(parseUsage(header).status, 'invalid');
});
