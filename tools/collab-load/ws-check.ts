/**
 * WebSocket check through the public address (Imperva) for the collab service
 * (Prompt 11, docs/collab/DEPLOY.md "Check WebSockets through Imperva").
 *
 * Signs in as a student through the normal API (or takes ACCESS_TOKEN, the
 * value of localStorage "token" in a signed-in browser, for accounts with
 * two-factor sign-in), gets real tickets from the API, then:
 *   1. /collab/doc: opens the document over wss, waits for "synced", writes one
 *      character and reads it back (round trip);
 *   2. /collab/rt: connects with the WebSocket transport only, then with
 *      HTTP long-polling only (the fallback when WebSockets are blocked);
 *   3. idle: keeps the document socket open without typing for IDLE_MINUTES
 *      (default 10) and reports if and when the connection drops, so the
 *      Imperva idle timeout can be compared with the 30 s Hocuspocus ping and
 *      the 25 s Socket.IO ping.
 *
 *   BASE_URL=https://gals.foodai.org  LOGIN=collab_01  PASSWORD=...  \
 *   GROUP_ID=<group uuid>  DOCUMENT_ID=<document uuid of that group>  \
 *   node --disable-warning=ExperimentalWarning ws-check.ts
 *
 * It writes one character into the document (a "·"); use a test document.
 * Nothing is printed of the password, the access token or the tickets.
 */
import WebSocket from 'ws';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { io } from 'socket.io-client';

const BASE = (process.env.BASE_URL ?? 'https://gals.foodai.org').replace(/\/$/, '');
const GROUP = process.env.GROUP_ID ?? '';
const DOC = process.env.DOCUMENT_ID ?? '';
const IDLE_MIN = Number(process.env.IDLE_MINUTES ?? '10');
if (!GROUP || !DOC) throw new Error('set GROUP_ID and DOCUMENT_ID');
const WS_BASE = BASE.replace(/^http/, 'ws');
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const say = (s: string) => console.log(`[${at()}] ${s}`);

async function token(): Promise<string> {
  if (process.env.ACCESS_TOKEN) return process.env.ACCESS_TOKEN;
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: process.env.LOGIN, password: process.env.PASSWORD }),
  });
  const j = (await r.json().catch(() => ({}))) as {
    accessToken?: string;
    requiresTwoFactor?: boolean;
  };
  if (!r.ok || !j.accessToken)
    throw new Error(
      `sign-in failed (${r.status})${j.requiresTwoFactor ? ': two-factor account, pass ACCESS_TOKEN instead' : ''}`,
    );
  return j.accessToken;
}

async function main() {
  const access = await token();
  const post = async (path: string) => {
    const r = await fetch(`${BASE}/api${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}` },
    });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return ((await r.json()) as { token: string }).token;
  };
  const results: Record<string, string> = {};

  // 1. Shared document over wss.
  const ydoc = new Y.Doc();
  const ws = new HocuspocusProviderWebsocket({
    url: `${WS_BASE}/collab/doc`,
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
  });
  const provider = new HocuspocusProvider({
    websocketProvider: ws,
    name: `doc:${DOC}`,
    document: ydoc,
    token: await post(`/collab/documents/${DOC}/ticket`),
  });
  provider.attach();
  const synced = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve('timeout after 20 s'), 20_000);
    provider.on('synced', () => {
      clearTimeout(timer);
      resolve('ok');
    });
    provider.on('authenticationFailed', () => {
      clearTimeout(timer);
      resolve('authentication failed');
    });
    ws.on('close', (e: { event?: { code?: number } }) =>
      say(`doc socket closed (code ${e?.event?.code ?? '?'})`),
    );
  });
  results['doc websocket'] = synced;
  say(`/collab/doc: ${synced}`);
  if (synced === 'ok') {
    const text = ydoc.getText('ws-check');
    text.insert(text.length, '·');
    await new Promise((r) => setTimeout(r, 1500));
    results['doc round trip'] = provider.hasUnsyncedChanges
      ? 'not confirmed within 1.5 s'
      : 'ok (server acknowledged the edit)';
    say(`round trip: ${results['doc round trip']}`);
  }

  // 2. Group room: WebSocket only, then long-polling only.
  for (const transport of ['websocket', 'polling'] as const) {
    const ticket = await post(`/collab/groups/${GROUP}/rt-ticket`);
    const r = await new Promise<string>((resolve) => {
      const s = io(BASE, {
        path: '/collab/rt',
        transports: [transport],
        auth: { ticket },
        reconnection: false,
      });
      const timer = setTimeout(() => {
        s.close();
        resolve('timeout after 20 s');
      }, 20_000);
      s.on('connect', () => {
        clearTimeout(timer);
        s.close();
        resolve('ok');
      });
      s.on('connect_error', (e) => {
        clearTimeout(timer);
        s.close();
        resolve(`error: ${e.message}`);
      });
    });
    results[`rt ${transport}`] = r;
    say(`/collab/rt (${transport}): ${r}`);
  }

  // 3. Idle behaviour of the document socket.
  if (synced === 'ok' && IDLE_MIN > 0) {
    say(`idle for ${IDLE_MIN} min (no typing)...`);
    let drops = 0;
    ws.on('disconnect', () => {
      drops++;
      say('doc socket disconnected');
    });
    ws.on('connect', () => say('doc socket connected again'));
    await new Promise((r) => setTimeout(r, IDLE_MIN * 60_000));
    results['idle'] =
      drops === 0 ? `no drop in ${IDLE_MIN} min` : `${drops} drop(s) in ${IDLE_MIN} min`;
  }
  provider.destroy();
  ws.destroy();
  console.log(JSON.stringify({ base: BASE, results }, null, 2));
  process.exit(results['doc websocket'] === 'ok' ? 0 : 2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
