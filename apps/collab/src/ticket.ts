/**
 * Collab tickets (DESIGN.md D10): HS256 JWTs issued by the API after its own
 * checks (sign-in, account state, enrolment, group membership). apps/collab
 * only verifies them, so all access rules stay in the API.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface CollabTicket {
  sub: string;
  room: string;
  doc: string;
  group: string;
  access: 'write' | 'read';
  /** Display name (group room tickets, for presence and typing). */
  name?: string;
  sid?: string;
  exp: number;
  iat: number;
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function verifyTicket(
  token: string,
  secret: string,
  nowS = Math.floor(Date.now() / 1000),
): CollabTicket {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed ticket');
  const [h, p, sig] = parts as [string, string, string];
  const header = JSON.parse(b64urlDecode(h).toString('utf8')) as { alg?: string };
  if (header.alg !== 'HS256') throw new Error('unexpected algorithm');
  const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const given = b64urlDecode(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new Error('bad signature');
  }
  const claims = JSON.parse(b64urlDecode(p).toString('utf8')) as CollabTicket & {
    aud?: string;
    iss?: string;
  };
  if (claims.aud !== 'gals-collab' || claims.iss !== 'gals-api') throw new Error('wrong audience');
  if (typeof claims.exp !== 'number' || claims.exp < nowS) throw new Error('ticket expired');
  if (!claims.sub || !claims.room) throw new Error('incomplete ticket');
  // Document rooms need the document id; group rooms (/collab/rt) the group id.
  if (claims.room.startsWith('doc:') && !claims.doc) throw new Error('incomplete ticket');
  if (claims.room.startsWith('group:') && claims.room !== `group:${claims.group}`) {
    throw new Error('incomplete ticket');
  }
  if (claims.access !== 'write' && claims.access !== 'read') throw new Error('incomplete ticket');
  return claims;
}

/** Test helper: sign a ticket the way the API does (HS256). */
export function signTicketForTests(claims: Record<string, unknown>, secret: string): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = enc({ alg: 'HS256', typ: 'JWT' });
  const p = enc({
    aud: 'gals-collab',
    iss: 'gals-api',
    iat: Math.floor(Date.now() / 1000),
    ...claims,
  });
  const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}
