import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { readOptions, startServer } from './server.ts';

async function withServer(enabled: boolean, fn: (base: string, port: number) => Promise<void>) {
  const server = await startServer(0, { enabled, startedAt: Date.now() });
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(`http://127.0.0.1:${port}`, port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('switch is off unless COLLAB_ENABLED is exactly "true"', () => {
  assert.equal(readOptions({}).enabled, false);
  assert.equal(readOptions({ COLLAB_ENABLED: 'false' }).enabled, false);
  assert.equal(readOptions({ COLLAB_ENABLED: 'true' }).enabled, true);
});

test('health is 200; ready follows the switch; anything else is 404', async () => {
  await withServer(false, async (base) => {
    assert.equal((await fetch(`${base}/collab/health`)).status, 200);
    assert.equal((await fetch(`${base}/collab/ready`)).status, 503);
    assert.equal((await fetch(`${base}/collab/doc`)).status, 404);
    assert.equal((await fetch(`${base}/`)).status, 404);
  });
  await withServer(true, async (base) => {
    assert.equal((await fetch(`${base}/collab/ready`)).status, 200);
  });
});

test('WebSocket upgrades are refused with 404 (no real-time feature yet)', async () => {
  await withServer(true, async (_base, port) => {
    const reply = await new Promise<string>((resolve, reject) => {
      const s = connect(port, '127.0.0.1', () => {
        s.write(
          'GET /collab/doc HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      let data = '';
      s.on('data', (d) => (data += d.toString()));
      s.on('end', () => resolve(data));
      s.on('error', reject);
    });
    assert.match(reply, /^HTTP\/1\.1 404/);
  });
});
