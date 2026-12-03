import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api } from '../../../lib/api';

/**
 * The group's live room on /collab/rt (Prompt 6): chat, attachment and
 * comment changes pushed by apps/collab, typing signals and who is online.
 * Every (re)connect asks the API for a fresh 5-minute ticket; apps/collab
 * closes connections whose ticket is older than 15 minutes, and we come back
 * straight away with a new one.
 */
export interface PresenceMember {
  userId: string;
  name: string;
}
export interface GroupRealtime {
  socket: Socket | null;
  connected: boolean;
  /** Increases on every successful (re)connect, so panels can reload what they missed. */
  epoch: number;
  online: PresenceMember[];
  typing: PresenceMember[];
  sendTyping: () => void;
}

export function useGroupRealtime(groupId: string, myId: string, enabled = true): GroupRealtime {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [online, setOnline] = useState<PresenceMember[]>([]);
  const [typing, setTyping] = useState<PresenceMember[]>([]);
  const typingTimers = useRef(new Map<string, number>());
  const lastTyping = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const s = io({
      path: '/collab/rt',
      // Called on every connection attempt: always a fresh ticket.
      auth: (cb) => {
        api
          .post<{ token: string }>(`/collab/groups/${groupId}/rt-ticket`)
          .then((t) => cb({ ticket: t.token }))
          .catch(() => cb({ ticket: '' }));
      },
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15_000,
    });
    const timers = typingTimers.current;
    s.on('connect', () => {
      setConnected(true);
      setEpoch((e) => e + 1);
    });
    s.on('disconnect', (reason) => {
      setConnected(false);
      setOnline([]);
      // The server closed an old ticket: reconnect with a new one.
      if (reason === 'io server disconnect') s.connect();
    });
    s.on('presence', (p: { members: PresenceMember[] }) => setOnline(p.members));
    s.on('typing', (who: PresenceMember) => {
      if (who.userId === myId) return;
      setTyping((list) => (list.some((x) => x.userId === who.userId) ? list : [...list, who]));
      window.clearTimeout(timers.get(who.userId));
      timers.set(
        who.userId,
        window.setTimeout(() => {
          setTyping((list) => list.filter((x) => x.userId !== who.userId));
          timers.delete(who.userId);
        }, 3000),
      );
    });
    setSocket(s);
    return () => {
      for (const t of timers.values()) window.clearTimeout(t);
      timers.clear();
      s.removeAllListeners();
      s.close();
      setSocket(null);
      setConnected(false);
    };
  }, [groupId, myId, enabled]);

  const sendTyping = () => {
    const now = Date.now();
    if (!socket?.connected || now - lastTyping.current < 1500) return;
    lastTyping.current = now;
    socket.emit('typing');
  };

  return { socket, connected, epoch, online, typing, sendTyping };
}

/** Subscribe to one realtime event while mounted. */
export function useRealtimeEvent<T>(
  socket: Socket | null,
  event: string,
  handler: (payload: T) => void,
): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!socket) return;
    const h = (p: T) => ref.current(p);
    socket.on(event, h);
    return () => {
      socket.off(event, h);
    };
  }, [socket, event]);
}
