import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import dgram from 'node:dgram';
import { Controller } from '../../src/core/controller.mjs';
import { rootDirectory, writeJson } from '../../src/core/config.mjs';

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function dnsResponder(t, address) {
  const server = dgram.createSocket('udp4');
  let queries = 0;
  server.on('message', (query, remote) => {
    queries++;
    const header = Buffer.from(query.subarray(0, 12));
    header.writeUInt16BE(0x8180, 2); header.writeUInt16BE(1, 6); header.writeUInt32BE(0, 8);
    const answer = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, ...address.split('.').map(Number)]);
    server.send(Buffer.concat([header, query.subarray(12), answer]), remote.port, remote.address);
  });
  await new Promise(resolve => server.bind(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, count: () => queries };
}
function proxyHttp(port, targetPort) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: `http://route.test:${targetPort}/fixture`, headers: { Host: `route.test:${targetPort}`, Connection: 'close' }, timeout: 4000 }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    request.on('error', reject); request.on('timeout', () => request.destroy(new Error('HTTP fixture timeout'))); request.end();
  });
}
function proxyDns(port, name = 'usage.test') {
  const labels = name.split('.').flatMap(label => [Buffer.from([label.length]), Buffer.from(label)]);
  const question = Buffer.concat([Buffer.from('123401000001000000000000', 'hex'), ...labels, Buffer.from('0000010001', 'hex')]);
  const frame = Buffer.alloc(question.length + 2); frame.writeUInt16BE(question.length); question.copy(frame, 2);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let received = Buffer.alloc(0); let connected = false;
    const finish = (error, answer) => { socket.destroy(); if (error) reject(error); else resolve(answer); };
    socket.setTimeout(5000, () => finish(new Error('DNS fixture timeout')));
    socket.on('error', error => finish(error));
    socket.on('end', () => { if (!socket.destroyed) finish(new Error('DNS tunnel ended early')); });
    socket.on('connect', () => socket.write('CONNECT 192.0.2.53:53 HTTP/1.1\r\nHost: 192.0.2.53:53\r\n\r\n'));
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      if (!connected) {
        const boundary = received.indexOf('\r\n\r\n');
        if (boundary < 0) return;
        if (!received.subarray(0, boundary).toString().includes('200')) return finish(new Error('DNS tunnel refused'));
        connected = true; received = received.subarray(boundary + 4); socket.write(frame);
      }
      if (received.length >= 2 && received.length >= received.readUInt16BE(0) + 2) finish(null, [...received.subarray(received.readUInt16BE(0) - 2, received.readUInt16BE(0) + 2)].join('.'));
    });
  });
}

test('advanced A -> B -> A preserves live group choice, route behavior and DNS isolation', { timeout: 45000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'clash live isolation '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = await dnsResponder(t, '127.0.0.1');
  const dnsA = await dnsResponder(t, '198.51.100.10');
  const dnsB = await dnsResponder(t, '198.51.100.20');
  const wildcardDns = await dnsResponder(t, '198.51.100.30');
  let hits = 0;
  const target = http.createServer((request, response) => { hits++; response.end('local-route-fixture'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { target.closeAllConnections(); target.close(resolve); }));
  const source = {
    dns: { servers: [{ type: 'udp', tag: 'local', server: '127.0.0.1', server_port: local.port }], strategy: 'ipv4_only' },
    inbounds: [{ type: 'mixed', tag: 'in', listen: '127.0.0.1', listen_port: await freePort() }],
    experimental: { clash_api: { external_controller: `127.0.0.1:${await freePort()}` }, cache_file: { enabled: false } },
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'selector', tag: 'select', outbounds: ['fixture'], default: 'fixture' }, { type: 'trojan', tag: 'fixture', server: '192.0.2.1', server_port: 443, password: 'fixture-password' }],
    route: { final: 'select', default_domain_resolver: 'local', rules: [{ action: 'sniff', sniffer: ['dns', 'http'] }, { protocol: 'dns', action: 'hijack-dns' }] },
  };
  const rootBytes = Buffer.from(JSON.stringify(source));
  await writeFile(path.join(root, 'sing-box.exe'), await readFile(path.join(rootDirectory, 'sing-box.exe')));
  await writeFile(path.join(root, 'config.json'), rootBytes);
  const proxy = { async status() { return { available: true, enabled: false, owned: false }; }, async restore() { return { restored: false }; }, async enable() { throw new Error('OS proxy must not be touched'); } };
  const startup = { async status() { return { available: true, enabled: false }; } };
  const controller = await new Controller({ root, proxy, startup, readyTimeout: 10000 }).init();
  t.after(async () => { if (controller.child) await controller.stop(); });
  const subscription = (prefix, dnsPort, destination) => ({
    proxies: [1, 2].map(index => ({ name: `${prefix}${index}`, type: 'trojan', server: `192.0.2.${index}`, port: 443, password: `fixture-${prefix}-${index}`, sni: `${prefix.toLowerCase()}.example.test` })),
    'proxy-groups': [{ name: `${prefix}-entry`, type: 'select', proxies: ['region', 'DIRECT'] }, { name: 'region', type: 'select', proxies: [`${prefix}1`, `${prefix}2`] }],
    rules: [`DOMAIN,route.test,${destination}`, `DOMAIN,${prefix.toLowerCase()}.test,REJECT`, 'MATCH,DIRECT'],
    dns: { nameserver: [`udp://127.0.0.1:${local.port}#DIRECT`], 'nameserver-policy': { '+.test': `udp://127.0.0.1:${local.port}`, '*.test': `udp://127.0.0.1:${wildcardDns.port}`, 'usage.test': [`udp://127.0.0.1:${dnsPort}#DIRECT`] }, ipv6: false },
  });
  const idA = await controller.subscriptions.import({ type: 'file', filename: 'A.yaml', content: JSON.stringify(subscription('A', dnsA.port, 'DIRECT')) });
  const idB = await controller.subscriptions.import({ type: 'file', filename: 'B.yaml', content: JSON.stringify(subscription('B', dnsB.port, 'REJECT')) });
  await controller.activate(idA);
  try { await controller.start(); } catch (error) { throw new Error(`${error.message}\n${controller.logs.map(item => item.message).join('\n')}`); }
  await controller.select('A2', 'region'); await controller.refresh(true);
  assert.equal((await controller.state()).currentNode, 'A2');
  assert.equal((await controller.clash('/proxies/region')).now, 'A2');
  const firstHttp = await proxyHttp(source.inbounds[0].listen_port, target.address().port);
  assert.equal(firstHttp.status, 200); assert.equal(firstHttp.body, 'local-route-fixture');
  const firstDns = await proxyDns(source.inbounds[0].listen_port);
  assert.equal(firstDns, '198.51.100.10');
  const oneLabelDns = await proxyDns(source.inbounds[0].listen_port, 'one.test');
  const deepLabelDns = await proxyDns(source.inbounds[0].listen_port, 'deep.one.test');
  const rootDns = await proxyDns(source.inbounds[0].listen_port, 'test');
  assert.equal(oneLabelDns, '198.51.100.30');
  assert.equal(deepLabelDns, '127.0.0.1');
  assert.equal(rootDns, '127.0.0.1');
  await controller.activate(idB); await controller.select('B2', 'region'); await controller.refresh(true);
  assert.equal((await controller.state()).currentNode, 'B2');
  assert(!JSON.stringify(controller.config.source.route).includes('a.test'));
  assert(!controller.config.source.dns.servers.some(server => server.server_port === dnsA.port));
  const hitsBeforeB = hits;
  const secondHttp = await proxyHttp(source.inbounds[0].listen_port, target.address().port).catch(error => ({ status: 0, error: error.message }));
  assert.notEqual(secondHttp.status, 200); assert.equal(hits, hitsBeforeB);
  const secondDns = await proxyDns(source.inbounds[0].listen_port);
  assert.equal(secondDns, '198.51.100.20');
  await controller.activate(idA); await controller.refresh(true);
  assert.equal((await controller.state()).currentNode, 'A2');
  assert.equal((await controller.clash('/proxies/region')).now, 'A2');
  assert(!controller.config.source.dns.servers.some(server => server.server_port === dnsB.port));
  const returnHttp = await proxyHttp(source.inbounds[0].listen_port, target.address().port);
  assert.equal(returnHttp.status, 200);
  const returnDns = await proxyDns(source.inbounds[0].listen_port);
  assert.equal(returnDns, '198.51.100.10');
  await controller.stop();
  const reloaded = await new Controller({ root, proxy, startup }).init();
  assert.equal(reloaded.store.get(idA).groupSelections.region, 'A2');
  assert.equal(reloaded.store.get(idB).groupSelections.region, 'B2');
  assert.deepEqual(await readFile(path.join(root, 'config.json')), rootBytes);
  await writeJson(path.join(rootDirectory, 'docs', 'evidence', 'clash-compatibility', 'live-engine.json'), {
    verifiedAt: new Date().toISOString(), kernel: controller.version,
    sequence: ['A', 'B', 'A'], groupSelections: ['A2', 'B2', 'A2'],
    httpStatus: [firstHttp.status, secondHttp.status, returnHttp.status],
    dnsAnswers: [firstDns, secondDns, returnDns], responderQueries: { A: dnsA.count(), B: dnsB.count() },
    overlappingPolicy: { exact: firstDns, wildcardOneLabel: oneLabelDns, deeperSuffix: deepLabelDns, suffixRoot: rootDns },
    cacheEnabled: false, persistedAfterReload: true, rootConfigUnchanged: true, osProxyUntouched: true,
  });
});
