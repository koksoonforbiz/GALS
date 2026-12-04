/**
 * Collaborative project course, Prompt 9: sensing and capture in the workspace.
 *  - the workspace cannot open without the permission gate;
 *  - lesson sensing runs in the workspace: webcam recording at the course's
 *    bitrate (400 kbit/s here), lean replay snapshots (every 10 s, one per
 *    panel switch, editor masked and labelled "#masked" in the AOIs);
 *  - COLLAB_WORKSPACE_OPENED and COLLAB_DOC_VIEWPORT reach the activity log,
 *    the session is joined to the group, and leaving the tab is logged.
 * The settings are put back to the defaults at the end.
 *
 * Needs the local stack as for collab-chat.e2e.spec.ts.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const STAFF_URL = process.env.E2E_STAFF_URL ?? 'http://localhost:5174';
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(240_000);
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

async function signIn(
  browser: Browser,
  base: string,
  entry: string,
  login: string,
  opts: { gate?: boolean; spyRecorder?: boolean } = {},
): Promise<Page> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 1280, height: 800 },
  });
  if (!opts.gate)
    await ctx.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  if (opts.spyRecorder)
    await ctx.addInitScript(() => {
      const w = window as unknown as { __recOpts: MediaRecorderOptions[] };
      w.__recOpts = [];
      const Orig = window.MediaRecorder;
      if (!Orig) return;
      class Spy extends Orig {
        constructor(stream: MediaStream, options?: MediaRecorderOptions) {
          super(stream, options);
          w.__recOpts.push(options ?? {});
        }
      }
      window.MediaRecorder = Spy;
      // Replay uploads are gzip Blobs the test runner cannot read from the
      // network: summarise them here (trigger, time, AOI labels, two flags).
      const r = window as unknown as { __replay: unknown[] };
      r.__replay = [];
      const origFetch = window.fetch.bind(window);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/logs/replay-snapshots') && init?.body instanceof Blob) {
          const gz = init.body.stream().pipeThrough(new DecompressionStream('gzip'));
          void new Response(gz)
            .text()
            .then((t) => {
              const body = JSON.parse(t) as {
                events?: Array<{
                  trigger: string;
                  capturedAt: number;
                  pageUrl: string;
                  aois?: Array<{ region: string }>;
                  html?: string;
                }>;
              };
              for (const e of body.events ?? [])
                r.__replay.push({
                  trigger: e.trigger,
                  capturedAt: e.capturedAt,
                  pageUrl: e.pageUrl,
                  regions: (e.aois ?? []).map((x) => x.region),
                  hasHtml: typeof e.html === 'string',
                  masked: (e.html ?? '').includes('data-replay-masked'),
                  leaked: (e.html ?? '').includes('cost to income and margins'),
                });
            })
            .catch(() => undefined);
        }
        return origFetch(input, init);
      };
    });
  const page = await ctx.newPage();
  // Group pop-ups (Prompt 10: weekly goal, meeting log) are not what this test
  // is about: close them whenever they appear (collab-prompts covers them).
  await page.addLocatorHandler(page.locator('[data-testid^="collab-popup-"]'), async (popup) => {
    await popup.getByRole('button', { name: 'Close the question' }).click();
  });
  // Lesson sensing in the workspace (Prompt 9) includes the eye-tracking
  // calibration screen when the course has eye tracking on: skip it.
  await page.addLocatorHandler(
    page.getByRole('heading', { name: 'Eye tracking calibration' }),
    () => page.getByRole('button', { name: 'Skip', exact: true }).click(),
  );
  await page.goto(`${base}${entry}`);
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/(student|teacher)/, { timeout: 30_000 });
  return page;
}

async function demoGroup(page: Page) {
  return page.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('token')}` };
    const rows = (await (await fetch('/api/enrollments/my', { headers: h })).json()) as Array<{
      course: { id: string; title: string };
    }>;
    const courseId = rows.find((r) => r.course.title === 'Collaborative Project (Demo)')!.course.id;
    const home = await (await fetch(`/api/collab/courses/${courseId}/home`, { headers: h })).json();
    return { courseId, groupId: home.group.id as string, me: home.me?.id as string | undefined };
  });
}

async function setCapture(staff: Page, courseId: string, body: object) {
  const status = await staff.evaluate(
    async ({ courseId, body }) =>
      (
        await fetch(`/api/collab/admin/courses/${courseId}/settings`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token')}`,
          },
          body: JSON.stringify(body),
        })
      ).status,
    { courseId, body },
  );
  expect(status).toBe(200);
}

interface Snapshot {
  trigger: string;
  capturedAt: number;
  pageUrl: string;
  regions: string[];
  hasHtml: boolean;
  masked: boolean;
  leaked: boolean;
}
interface Activity {
  action: string;
  courseId?: string;
  metadata?: Record<string, unknown>;
}

test('the workspace cannot open without the permission gate', async ({ browser }) => {
  const probe = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(probe);
  await probe.context().close();

  const p = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01', { gate: true });
  const workspaceCalls: string[] = [];
  p.on('request', (r) => {
    if (/\/api\/collab\/groups\/[^/]+\/(workspace|documents)/.test(r.url()))
      workspaceCalls.push(r.url());
  });
  await p.goto(`${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`);
  await expect(p.getByRole('heading', { name: 'Before you begin' })).toBeVisible({
    timeout: 20_000,
  });
  await p.waitForTimeout(2_000);
  await expect(p.getByTestId('collab-doc-tab')).toHaveCount(0);
  expect(workspaceCalls).toEqual([]);
});

test('sensing in the workspace: bitrate, lean snapshots, events and session link', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01', {
    spyRecorder: true,
  });
  const { courseId, groupId } = await demoGroup(a);
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await setCapture(t, courseId, { webcamKbps: 400, snapshotMode: 'lean' });

  try {
    const activity: Activity[] = [];
    const visibility: Array<{ visibleState: string; pageUrl: string }> = [];
    a.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() !== 'POST') return;
      if (path === '/api/activity-log/batch') {
        activity.push(...((r.postDataJSON() as { events?: Activity[] }).events ?? []));
      } else if (path === '/api/logs/visibility') {
        const body = r.postDataJSON() as {
          events?: Array<{ visibleState: string; pageUrl: string }>;
        };
        visibility.push(...(body.events ?? []));
      }
    });
    const linked = a.waitForResponse(
      (r) => r.url().includes(`/api/collab/groups/${groupId}/session-link`),
      { timeout: 60_000 },
    );
    await a.goto(`${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`);
    expect((await linked).status()).toBe(201);

    // Webcam recording as in lessons, at the course's 400 kbit/s.
    await expect
      .poll(
        () => a.evaluate(() => (window as unknown as { __recOpts: unknown[] }).__recOpts.length),
        {
          timeout: 60_000,
        },
      )
      .toBeGreaterThan(0);
    const opts = await a.evaluate(
      () => (window as unknown as { __recOpts: MediaRecorderOptions[] }).__recOpts[0],
    );
    expect(opts.videoBitsPerSecond).toBe(400_000);
    const leanFrom = await a.evaluate(() => Date.now());
    const snapshots = () =>
      a.evaluate(() => (window as unknown as { __replay: Snapshot[] }).__replay);

    // A document with text in view, read with recent input.
    const title = `Sensing ${Date.now()}`;
    await a.getByLabel('New document title').fill(title);
    await a.getByRole('button', { name: 'New document' }).click();
    await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
    await a.locator('.ProseMirror').click();
    await a.keyboard.type('Our group compares the two banks on cost to income and margins.');
    await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
      timeout: 30_000,
    });
    // A panel switch: one lean snapshot.
    await a.getByRole('tab', { name: 'My AI assistant' }).click();
    await a.mouse.move(400, 400);
    await a.waitForTimeout(6_500);
    await a.mouse.move(420, 420);
    await a.evaluate(() =>
      window.dispatchEvent(new CustomEvent('ats:activity-flush', { detail: [] })),
    );

    await expect
      .poll(() => activity.some((e) => e.action === 'COLLAB_DOC_VIEWPORT'), { timeout: 30_000 })
      .toBe(true);
    const opened = activity.find((e) => e.action === 'COLLAB_WORKSPACE_OPENED');
    expect(opened).toMatchObject({
      courseId,
      metadata: { groupId, snapshotMode: 'lean', webcamKbps: 400 },
    });
    const viewport = activity.find((e) => e.action === 'COLLAB_DOC_VIEWPORT')!;
    expect(viewport.metadata).toMatchObject({ groupId });
    const authors = viewport.metadata!.authorsInView as Record<string, number>;
    expect(Object.values(authors).reduce((s, n) => s + n, 0)).toBeGreaterThan(20);
    expect(viewport.metadata!.ownCharsInView).toBeGreaterThan(20);
    // Sensing state changes are logged in the workspace too.
    expect(activity.some((e) => e.action === 'RECORDING_STARTED' && e.courseId === courseId)).toBe(
      true,
    );

    // Lean replay: the switch snapshot, the editor masked and labelled, periodic >= ~10 s apart.
    await expect
      .poll(async () => (await snapshots()).some((s) => s.trigger === 'collab-switch'), {
        timeout: 40_000,
      })
      .toBe(true);
    const lean = (await snapshots()).filter(
      (s) => s.capturedAt >= leanFrom && s.pageUrl.includes('/student/collab/'),
    );
    const withEditor = lean.filter((s) => s.regions.some((x) => x.startsWith('collab-editor:')));
    expect(withEditor.length).toBeGreaterThan(0);
    for (const s of withEditor) {
      const editor = s.regions.filter((x) => x.startsWith('collab-editor:'));
      expect(editor.every((x) => x.endsWith('#masked'))).toBe(true);
      if (s.hasHtml) expect(s).toMatchObject({ masked: true, leaked: false });
    }
    const periodic = lean
      .filter((s) => s.trigger === 'periodic')
      .map((s) => s.capturedAt)
      .sort((x, y) => x - y);
    for (let i = 1; i < periodic.length; i++)
      expect(periodic[i]! - periodic[i - 1]!).toBeGreaterThanOrEqual(9_000);
    expect(lean.some((s) => s.trigger === 'scroll-end')).toBe(false);

    // Leaving the tab is logged in the workspace (time away from GALS).
    await a.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect
      .poll(
        () =>
          visibility.some(
            (v) => v.visibleState === 'hidden' && v.pageUrl.includes('/student/collab/'),
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
    await a.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  } finally {
    await setCapture(t, courseId, { webcamKbps: 800, snapshotMode: 'default' });
  }
});
