// Authored for lool. Not ported from upstream.
//
// Unit coverage for the Host and Origin guard (auth/host-origin.ts) that
// gates every request and the WS `verifyClient` upgrade hook. No Fastify
// boot, so it runs in sandboxes that EPERM on listen.
//
// GAP R21: under --allow-lan the old list accepted any private-IP or
// .local origin. Now only this machine's own names and addresses, as the
// page's own origin, plus the loopback dev servers.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { hostname, networkInterfaces } from 'node:os';

import { createHostGuard } from '../auth/host-origin.ts';

const lan = createHostGuard(true);
const local = createHostGuard(false);
const ownIp = Object.values(networkInterfaces())
  .flatMap((a) => a ?? [])
  .find((a) => a.family === 'IPv4' && !a.internal)?.address;

describe('createHostGuard', () => {
  test('loopback Hosts pass, with or without a port', () => {
    for (const g of [lan, local]) {
      for (const h of [
        'localhost',
        'localhost:3000',
        '127.0.0.1:3000',
        '[::1]:3000',
        'LOCALHOST',
      ]) {
        assert.notEqual(g.allowedHost(h), null, h);
      }
    }
  });

  test('foreign Hosts are refused, also private addresses that are not ours', () => {
    for (const g of [lan, local]) {
      for (const h of [undefined, '', 'evil.com', 'localhost.evil.com', '10.255.255.254:3000']) {
        assert.equal(g.allowedHost(h), null, String(h));
      }
    }
  });

  test("this machine's name and address only with --allow-lan", () => {
    const name = `${hostname().toLowerCase()}.local:3000`;
    assert.notEqual(lan.allowedHost(name), null);
    assert.equal(local.allowedHost(name), null);
    if (ownIp !== undefined) {
      assert.notEqual(lan.allowedHost(`${ownIp}:3000`), null);
      assert.equal(local.allowedHost(`${ownIp}:3000`), null);
    }
  });

  test('the dev and e2e Vite origins pass whatever the Host (the proxy)', () => {
    for (const port of [5173, 5174, 4173]) {
      for (const h of ['localhost', '127.0.0.1', '[::1]']) {
        assert.equal(local.originAllowed(`http://${h}:${port}`, 'localhost:3001'), true);
      }
    }
  });

  test("the page's own origin passes; another port or host does not", () => {
    assert.equal(local.originAllowed('http://localhost:3000', 'localhost:3000'), true);
    assert.equal(local.originAllowed('http://localhost', 'localhost:80'), true);
    assert.equal(local.originAllowed('http://localhost:8080', 'localhost:3000'), false);
    assert.equal(local.originAllowed('http://127.0.0.1:3000', 'localhost:3000'), false);
    if (ownIp !== undefined) {
      assert.equal(lan.originAllowed(`http://${ownIp}:3000`, `${ownIp}:3000`), true);
    }
  });

  test('foreign, null and private-IP origins are refused', () => {
    for (const o of [
      'http://evil.com',
      'https://evil.com',
      'null',
      'http://192.168.77.77:3000',
      'http://lool-laptop.local:3000',
      'http://[fe80::1%25eth0]:3000',
    ]) {
      assert.equal(lan.originAllowed(o, 'localhost:3000'), false, o);
    }
    // Same host as the request, but the Host itself is not ours.
    assert.equal(lan.originAllowed('http://evil.com', 'evil.com'), false);
  });
});
