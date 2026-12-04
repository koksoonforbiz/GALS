# Collaborative project course: load test

Tool: `tools/collab-load/load.ts` (Prompt 11). It creates its own project, groups and documents ("LOAD TEST <run>") in the target database, signs collab tickets with the target's secret, and runs every simulated student in one Node process:

- **Documents:** each member types into the group's shared document in bursts (one character every 150 to 350 ms for 5 to 15 s), then pauses for 10 to 30 s.
- **Group room:** each member is in the group room and sends typing signals while typing (about 1 in 20 characters).
- **Latency probe:** every 2 s each member writes a timestamp into the document. The other members measure when it arrives, which gives the edit latency end to end through the collab service. All clients share one clock because they run on the same machine.

Run against staging or a local stack only; `collab_doc_update` is append-only, so the rows stay. How to run: header of `load.ts`, and `docs/collab/DEPLOY.md` section 12.

## Results

### 4 December 2026, local stack (developer laptop), 30 groups of 4 for 15 minutes

Target: `ws://127.0.0.1:4100`, the collab service running directly with Node 24, with no nginx, TLS or Imperva in between. Postgres 16 ran in WSL Docker. The load generator ran on the same laptop.

| Measure | Result | Target |
|---|---|---|
| Clients | 120 (30 groups x 4), all connected | |
| Edits sent | 142,621 (about 158 a second) | |
| Edit latency p50 / p95 / p99 | 1 / **2** / 3 ms (156,354 samples) | p95 under 300 ms: **met** |
| Connection failures | **0** | 0 |
| Typing signals | 7,312 sent, 18,837 delivered to teammates | |
| Collab service CPU | 81 CPU seconds in 15 min, about 9% of one core | |
| Collab service memory (working set) | 129 MB at the start, 212 MB after 4 min, **238 MB** at the end (growth slowing) | container limit 1 GB |
| Postgres: `collab_doc_update` | +194,740 rows, **+49.8 MB** | |
| Postgres: `collab_doc_snapshot` | +5.5 MB | |
| Load generator | 83 CPU seconds, 311 MB peak | |

What this means:

- The service itself is far from its limits at the expected class size: 30 groups typing at once used under a tenth of a core and about a quarter of the container memory limit.
- **Database growth** is about 55 MB per 15 minutes at this (heavy, everyone typing) intensity, so about 220 MB per class-hour, or roughly 1.8 MB per student-hour of active typing. Realistic sessions (reading, chatting, the AI assistant) type far less. This is small next to the existing session replay data (about 160 MB per learner-hour, DESIGN.md capacity notes), so the `/home` capacity plan is unchanged.
- Memory grew steadily through the run, by roughly 100 MB over 120 open documents, and was still rising slowly at the end. Watch it in the staging run, and over a long real session, with `docker stats`. Hocuspocus unloads a document when its last client leaves.

Not covered locally: nginx, TLS and the Imperva path, plus the network between clients and server. The staging run below covers nginx and TLS. Imperva needs the browser check in DEPLOY.md section 8.

### Staging on lithium: **not run yet**

To do before the demo (DEPLOY.md definition of done):

```sh
# on the laptop, with the SSH tunnel -L 18443:127.0.0.1:18443 to lithium
DATABASE_URL=<staging database URL, through a tunnel to the staging postgres>
COLLAB_TICKET_SECRET=<staging secret, read on the server, never pasted into a chat>
COLLAB_URL=wss://localhost:18443 NODE_TLS_REJECT_UNAUTHORIZED=0 \
LOAD_GROUPS=30 LOAD_CLIENTS=4 LOAD_MINUTES=15 node --disable-warning=ExperimentalWarning load.ts
# on lithium, at the same time
docker stats --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' gals-staging-collab-1 gals-staging-postgres-1
```

Staging Postgres is not published on lithium. Either run the load generator on lithium itself (Node 24 inside the collab image, with the tool copied in), or open a tunnel to the staging Postgres container. Record the results in a new table here.
