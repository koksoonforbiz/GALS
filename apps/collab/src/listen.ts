/**
 * LISTEN on the Postgres channel the API notifies after every chat, attachment
 * or comment write (DESIGN.md D13). One dedicated connection; reconnects with
 * backoff, so a database restart only pauses live delivery (browsers reload
 * history when they reconnect).
 */
import pg from 'pg';

export const RT_CHANNEL = 'collab_rt';

export function listenForEvents(
  databaseUrl: string,
  onPayload: (payload: string) => void,
  log: (msg: string) => void = (m) => console.log(m),
) {
  let client: pg.Client | null = null;
  let stopped = false;
  let delay = 1000;
  let healthy = false;

  const connect = async () => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: databaseUrl, application_name: 'gals-collab-rt' });
    client = c;
    const retry = () => {
      healthy = false;
      if (stopped || client !== c) return;
      client = null;
      c.end().catch(() => undefined);
      setTimeout(() => void connect(), delay).unref();
      delay = Math.min(delay * 2, 30_000);
    };
    c.on('error', (err) => {
      log(`collab rt listen: ${err.message}`);
      retry();
    });
    c.on('end', retry);
    c.on('notification', (msg) => {
      if (msg.channel === RT_CHANNEL && msg.payload) onPayload(msg.payload);
    });
    try {
      await c.connect();
      await c.query(`LISTEN ${RT_CHANNEL}`);
      healthy = true;
      delay = 1000;
    } catch (err) {
      log(`collab rt listen: ${(err as Error).message}`);
      retry();
    }
  };
  void connect();

  return {
    healthy: () => healthy,
    stop: async () => {
      stopped = true;
      healthy = false;
      const c = client;
      client = null;
      await c?.end().catch(() => undefined);
    },
  };
}
