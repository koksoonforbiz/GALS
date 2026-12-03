/**
 * apps/collab: real-time service of the collaborative project course
 * (docs/collab/DESIGN.md section 4). Runs on Node 24's built-in TypeScript
 * type stripping, so there is no build step and no runtime dependency yet.
 *
 * Prompt 2 skeleton: health and readiness only. Hocuspocus (/collab/doc) and
 * Socket.IO (/collab/rt) arrive in Prompts 4 and 6. Until then every other
 * path, including WebSocket upgrades, is refused with 404 so nothing can
 * depend on it by accident.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

export interface CollabServerOptions {
  enabled: boolean;
  startedAt?: number;
}

export function readOptions(env: NodeJS.ProcessEnv = process.env): CollabServerOptions {
  return { enabled: env.COLLAB_ENABLED === 'true' };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function handleRequest(
  opts: CollabServerOptions,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const path = (req.url ?? '/').split('?')[0];
  if (req.method === 'GET' && (path === '/collab/health' || path === '/health')) {
    // Liveness: the process is up. Says nothing about the switch.
    return json(res, 200, { status: 'ok', service: 'collab' });
  }
  if (req.method === 'GET' && (path === '/collab/ready' || path === '/ready')) {
    // Readiness: off when the switch is off, so nginx and monitors can tell.
    return json(res, opts.enabled ? 200 : 503, {
      ready: opts.enabled,
      uptimeS: Math.round((Date.now() - (opts.startedAt ?? Date.now())) / 1000),
    });
  }
  return json(res, 404, { error: 'not_found' });
}

/** WebSocket upgrades are not served yet: answer 404 and close. */
export function refuseUpgrade(_req: IncomingMessage, socket: Duplex): void {
  socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}

export function startServer(port: number, opts: CollabServerOptions) {
  const server = createServer((req, res) => handleRequest(opts, req, res));
  server.on('upgrade', refuseUpgrade);
  server.headersTimeout = 30_000;
  server.requestTimeout = 60_000;
  return new Promise<typeof server>((resolve) => server.listen(port, () => resolve(server)));
}

const isMain =
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('server.ts');
if (isMain && !process.env.COLLAB_NO_LISTEN) {
  const port = Number(process.env.PORT ?? 4100);
  const opts = { ...readOptions(), startedAt: Date.now() };
  const server = await startServer(port, opts);
  console.log(`collab listening on ${port} (enabled=${opts.enabled})`);
  const stop = (signal: string) => {
    console.log(`collab ${signal}: closing`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
