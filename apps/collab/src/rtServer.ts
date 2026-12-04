/**
 * Group chat and presence over Socket.IO on /collab/rt (Prompt 6,
 * DESIGN.md D4 and D13).
 *
 *  - Authentication: only a collab ticket from the API whose room is
 *    `group:<groupId>`. Staff tickets are read-only: they receive events but
 *    cannot send typing signals and are not shown in presence.
 *  - The API stores chat messages, attachments and comments, then calls
 *    pg_notify('collab_rt', ...). This service LISTENs and pushes each event
 *    to the group's room (io.local, so with the Redis adapter every node
 *    delivers to its own sockets exactly once).
 *  - Typing and presence are live only (never stored).
 *  - Connections are closed once their ticket is older than 15 minutes; the
 *    browser reconnects with a fresh ticket, so a removed member is out
 *    within minutes.
 */
import type { Server as HttpServer } from 'node:http';
import { Server, type ServerOptions, type Socket } from 'socket.io';
import { verifyTicket, type CollabTicket } from './ticket.ts';

export const RT_PATH = '/collab/rt';
export const RT_EVENTS = [
  'chat:new',
  'chat:update',
  'attachments:update',
  'comments:update',
  'pastes:update',
  'documents:update',
  'probes:update',
] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RtOptions {
  ticketSecret: string;
  /** Close connections whose ticket was issued longer ago than this (default 15 min). */
  maxTicketAgeS?: number;
  sweepMs?: number;
  log?: (msg: string) => void;
  /** Socket.IO adapter (Redis) when more than one collab node runs. */
  adapter?: ServerOptions['adapter'];
}

interface RtData {
  ticket: CollabTicket;
  room: string;
  lastTypingAt: number;
}

export interface PresenceEntry {
  userId: string;
  name: string;
}

export function createRtServer(http: HttpServer, opts: RtOptions) {
  const log = opts.log ?? ((m: string) => console.log(m));
  const maxAgeS = opts.maxTicketAgeS ?? 15 * 60;
  const io = new Server(http, {
    path: RT_PATH,
    serveClient: false,
    // /collab/doc upgrades are handled elsewhere on the same server.
    destroyUpgrade: false,
    maxHttpBufferSize: 64 * 1024,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    ...(opts.adapter ? { adapter: opts.adapter } : {}),
  });

  io.use((socket, next) => {
    const token = (socket.handshake.auth as { ticket?: unknown } | undefined)?.ticket;
    try {
      if (typeof token !== 'string') throw new Error('no ticket');
      const ticket = verifyTicket(token, opts.ticketSecret);
      if (!ticket.room.startsWith('group:') || !UUID.test(ticket.group))
        throw new Error('not a group room');
      (socket.data as RtData) = { ticket, room: ticket.room, lastTypingAt: 0 };
      next();
    } catch (err) {
      log(`collab rt: refused (${(err as Error).message})`);
      next(new Error('forbidden'));
    }
  });

  const presence = async (room: string): Promise<PresenceEntry[]> => {
    const sockets = await io.in(room).fetchSockets();
    const seen = new Map<string, PresenceEntry>();
    for (const s of sockets) {
      const t = (s.data as RtData).ticket;
      if (t.access === 'write' && !seen.has(t.sub))
        seen.set(t.sub, { userId: t.sub, name: t.name ?? 'Member' });
    }
    return [...seen.values()];
  };
  const emitPresence = async (room: string) => {
    try {
      io.to(room).emit('presence', { members: await presence(room) });
    } catch (err) {
      log(`collab rt: presence failed (${(err as Error).message})`);
    }
  };

  io.on('connection', (socket: Socket) => {
    const data = socket.data as RtData;
    void socket.join(data.room);
    void emitPresence(data.room);
    socket.on('typing', () => {
      if (data.ticket.access !== 'write') return;
      const now = Date.now();
      if (now - data.lastTypingAt < 1000) return;
      data.lastTypingAt = now;
      socket
        .to(data.room)
        .emit('typing', { userId: data.ticket.sub, name: data.ticket.name ?? 'Member' });
    });
    socket.on('disconnect', () => void emitPresence(data.room));
  });

  // Tickets are short-lived; long connections are asked to come back with a new one.
  const sweep = setInterval(() => {
    const now = Math.floor(Date.now() / 1000);
    for (const s of io.of('/').sockets.values()) {
      const t = (s.data as RtData | undefined)?.ticket;
      if (t && now - t.iat > maxAgeS) s.disconnect(true);
    }
  }, opts.sweepMs ?? 60_000);
  sweep.unref();

  /** A pg_notify payload from the API: push it to the group's room. */
  const deliver = (payload: string): boolean => {
    let msg: { g?: unknown; t?: unknown; id?: unknown; d?: unknown; fetch?: unknown };
    try {
      msg = JSON.parse(payload) as typeof msg;
    } catch {
      return false;
    }
    if (typeof msg.g !== 'string' || !UUID.test(msg.g)) return false;
    if (!(RT_EVENTS as readonly unknown[]).includes(msg.t)) return false;
    io.local.to(`group:${msg.g}`).emit(msg.t as string, {
      id: typeof msg.id === 'string' ? msg.id : undefined,
      data: msg.d,
      fetch: msg.fetch === true,
    });
    return true;
  };

  return {
    io,
    deliver,
    presence,
    close: async () => {
      clearInterval(sweep);
      await new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
}
