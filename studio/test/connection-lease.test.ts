// Goal: live peers remain connected, while revoked and abandoned peers release compute.
// Method: drive real WebSocket pairs with bounded heartbeat intervals and deadlines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { maintainConnection } from '../src/features/collaboration/connectionLease';

test('access refresh and heartbeats keep an authorized collaboration socket open', { timeout: 5000 }, async () => {
  const { server, client, socket } = await connectedPair();
  let pings = 0;
  let checks = 0;
  // Settled by the traffic itself once three access checks and two heartbeats have happened, or the socket closed.
  let enough: () => void = () => {};
  const traffic = new Promise<void>((resolve) => {
    enough = () => {
      if ((checks >= 3 && pings >= 2) || client.readyState !== WebSocket.OPEN) {
        resolve();
      }
    };
  });
  client.on('close', () => enough());
  client.on('message', (data) => {
    if (data.toString() === JSON.stringify({ type: 'ping' })) {
      pings++;
      client.send(JSON.stringify({ type: 'pong' }));
      enough();
    }
  });
  maintainConnection(
    socket,
    async () => {
      checks++;
      enough();
      return true;
    },
    { checkEvery: 50, pingEvery: 500 },
  );
  try {
    // Observe actual traffic instead of assuming heavily parallel tests can
    // service a 10 ms heartbeat or finish three checks within 150 ms.
    await traffic;
    assert.ok(checks >= 3);
    assert.equal(client.readyState, WebSocket.OPEN);
    const message = new Promise<string>((resolve) => {
      const received = (data: RawData) => {
        if (String(data) === 'still connected') {
          client.off('message', received);
          resolve(String(data));
        }
      };
      client.on('message', received);
    });
    socket.send('still connected');
    assert.equal(await message, 'still connected');
  } finally {
    client.terminate();
    socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('revoked access closes the socket instead of silently extending its authorization', async () => {
  const { server, client, socket } = await connectedPair();
  maintainConnection(socket, async () => false, { checkEvery: 10, pingEvery: 100 });
  const result: unknown[] = await once(client, 'close');
  const code = result[0];
  assert.equal(code, 4001);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function connectedPair() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const connection = once(server, 'connection');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  await once(client, 'open');
  const result: unknown[] = await connection;
  const socket = result[0];
  assert.ok(socket instanceof WebSocket);
  return { server, client, socket };
}

test(
  'a client that stops responding is disconnected even when the transport remains open',
  {
    timeout: 5000,
  },
  async () => {
    const { server, client, socket } = await connectedPair();
    client.once('message', () => client.send(JSON.stringify({ type: 'pong' })));
    maintainConnection(socket, undefined, { pingEvery: 15 });
    await once(client, 'close');
    assert.equal(client.readyState, WebSocket.CLOSED);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  },
);

test(
  'a client that never replies cannot keep a container awake indefinitely',
  {
    timeout: 5000,
  },
  async () => {
    const { server, client, socket } = await connectedPair();
    let pings = 0;
    client.on('message', () => pings++);
    try {
      maintainConnection(socket, undefined, { pingEvery: 30 });
      await once(client, 'close');
      assert.equal(client.readyState, WebSocket.CLOSED);
      assert.ok(pings <= 3, 'outgoing heartbeats cannot renew their own lease');
    } finally {
      client.terminate();
      socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

// The clock is the test's: with real timers, one stall of three intervals on a loaded machine
// drops a healthy peer. Each tick sends one ping and waits for the reply to reach the server.
test(
  'Vite ping messages renew the lease without a document-style pong response',
  {
    timeout: 5000,
  },
  async (context) => {
    const { server, client, socket } = await connectedPair();
    client.on('message', () => client.send(JSON.stringify({ type: 'ping' })));
    context.mock.timers.enable({ apis: ['Date', 'setInterval'] });
    try {
      maintainConnection(socket, undefined, { pingEvery: 100 });
      // Ten intervals are more than three times the initial lease of three.
      for (let interval = 1; interval <= 10; interval++) {
        const reply = once(socket, 'message');
        context.mock.timers.tick(100);
        // A dropped socket sends no ping, so fail here instead of waiting for a reply.
        assert.equal(socket.readyState, WebSocket.OPEN, `preview traffic keeps the lease at interval ${interval}`);
        await reply;
      }
      assert.equal(client.readyState, WebSocket.OPEN);
    } finally {
      client.terminate();
      socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
