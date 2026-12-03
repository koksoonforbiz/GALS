/**
 * apps/collab: real-time service of the collaborative project course
 * (docs/collab/DESIGN.md section 4). Runs on Node 24's built-in TypeScript
 * type stripping (no build step).
 *
 *   GET  /collab/health   liveness
 *   GET  /collab/ready    readiness (switch on, database reachable)
 *   WS   /collab/doc      shared documents (Hocuspocus, Prompt 4)
 *   WS   /collab/rt       group chat, typing and presence (Socket.IO, Prompt 6)
 * Everything else answers 404.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { Db } from './persistence.ts';

export interface CollabServerOptions {
  enabled: boolean;
  startedAt?: number;
  /** Readiness probe for dependencies (database). */
  ready?: () => Promise<boolean>;
  /** Handles WebSocket upgrades on /collab/doc. */
  onDocUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  /** Socket.IO is attached for /collab/rt (it handles those upgrades itself). */
  rt?: boolean;
}

export function readOptions(env: NodeJS.ProcessEnv = process.env): { enabled: boolean } {
  return { enabled: env.COLLAB_ENABLED === 'true' };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function handleRequest(
  opts: CollabServerOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const path = (req.url ?? '/').split('?')[0];
  if (req.method === 'GET' && (path === '/collab/health' || path === '/health')) {
    return json(res, 200, { status: 'ok', service: 'collab' });
  }
  if (req.method === 'GET' && (path === '/collab/ready' || path === '/ready')) {
    const deps = opts.enabled && (opts.ready ? await opts.ready().catch(() => false) : true);
    return json(res, deps ? 200 : 503, {
      ready: deps,
      uptimeS: Math.round((Date.now() - (opts.startedAt ?? Date.now())) / 1000),
    });
  }
  return json(res, 404, { error: 'not_found' });
}

/** WebSocket upgrades that are not served: answer 404 and close. */
export function refuseUpgrade(_req: IncomingMessage, socket: Duplex): void {
  socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

export function startServer(port: number, opts: CollabServerOptions) {
  const server = createServer((req, res) => {
    void handleRequest(opts, req, res);
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/collab/doc' && opts.enabled && opts.onDocUpgrade)
      return opts.onDocUpgrade(req, socket, head);
    // Socket.IO's own upgrade listener takes /collab/rt when it is attached.
    if (path.startsWith('/collab/rt/') && opts.enabled && opts.rt) return;
    return refuseUpgrade(req, socket);
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 60_000;
  return new Promise<typeof server>((resolve) => server.listen(port, () => resolve(server)));
}

/** Production wiring: database, Hocuspocus, WebSocket upgrades, graceful shutdown. */
async function main(): Promise<void> {
  const env = process.env;
  const port = Number(env.PORT ?? 4100);
  const { enabled } = readOptions(env);
  let db: Db | null = null;
  let docs: Awaited<ReturnType<typeof import('./docServer.ts').createDocServer>> | null = null;
  let onDocUpgrade: CollabServerOptions['onDocUpgrade'];
  let rt: ReturnType<typeof import('./rtServer.ts').createRtServer> | null = null;
  let listener: ReturnType<typeof import('./listen.ts').listenForEvents> | null = null;

  if (enabled) {
    const secret = env.COLLAB_TICKET_SECRET ?? '';
    if (!env.DATABASE_URL || secret.length < 32) {
      console.error(
        'collab: DATABASE_URL and COLLAB_TICKET_SECRET (32+ characters) are required when COLLAB_ENABLED=true',
      );
      process.exit(1);
    }
    const { makePool } = await import('./persistence.ts');
    const { createDocServer, attachWebSocket } = await import('./docServer.ts');
    db = makePool(env.DATABASE_URL);
    docs = createDocServer({ db, ticketSecret: secret, enabled });
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
    const hp = docs.hocuspocus;
    onDocUpgrade = (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers.set(k, v);
          else if (Array.isArray(v)) headers.set(k, v.join(', '));
        }
        const request = new Request(`http://collab${req.url ?? '/collab/doc'}`, { headers });
        attachWebSocket(hp, ws, request);
      });
    };
  }

  const ready = async () => {
    if (!db) return false;
    await db.query('SELECT 1');
    return listener?.healthy() ?? false;
  };
  const server = await startServer(port, {
    enabled,
    startedAt: Date.now(),
    ready,
    onDocUpgrade,
    rt: enabled,
  });
  if (enabled) {
    // Group chat and presence (/collab/rt). With COLLAB_REDIS_URL (Redis
    // database 2, DESIGN.md D5) several collab nodes share rooms.
    const { createRtServer } = await import('./rtServer.ts');
    const { listenForEvents } = await import('./listen.ts');
    let adapter;
    if (env.COLLAB_REDIS_URL) {
      const { Redis } = await import('ioredis');
      const { createAdapter } = await import('@socket.io/redis-adapter');
      const pub = new Redis(env.COLLAB_REDIS_URL);
      adapter = createAdapter(pub, pub.duplicate(), { key: 'collab:socket.io' });
    }
    rt = createRtServer(server, { ticketSecret: env.COLLAB_TICKET_SECRET ?? '', adapter });
    listener = listenForEvents(env.DATABASE_URL ?? '', rt.deliver);
  }
  console.log(`collab listening on ${port} (enabled=${enabled})`);

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`collab ${signal}: flushing and closing`);
    setTimeout(() => process.exit(0), 10_000).unref();
    try {
      await docs?.shutdown();
      await listener?.stop();
      await rt?.close();
      await db?.end?.();
    } catch (err) {
      console.error(`collab shutdown: ${(err as Error).message}`);
    }
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('src/server.ts');
if (isMain && !process.env.COLLAB_NO_LISTEN) {
  void main();
}
