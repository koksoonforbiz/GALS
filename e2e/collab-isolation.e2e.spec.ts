/**
 * Collaborative project course: an existing course is unaffected
 * (docs/collab/INTEGRATION_POINTS.md, I4 and I5; Prompt 2 acceptance).
 *
 * With COLLAB_ENABLED off, or on with no collab course configured, the
 * prompting course behaves as before: /api/collab/health matches the switch,
 * the collab route for that course sends the student back to the normal
 * course page, and the interactive lesson still renders.
 *
 * Needs the local stack with the prompting course (see
 * interactive-lesson.e2e.spec.ts) and:
 *   E2E_BASE_URL, E2E_STUDENT_LOGIN, E2E_STUDENT_PASSWORD
 *   E2E_COLLAB_ENABLED=true|false   (what the API was started with)
 */
import { test, expect } from '@playwright/test';

const LOGIN = process.env.E2E_STUDENT_LOGIN;
const PASSWORD = process.env.E2E_STUDENT_PASSWORD;
const COLLAB_ON = process.env.E2E_COLLAB_ENABLED === 'true';
const COURSE_TITLE = 'Advanced Prompt Engineering and AI Collaboration';

test.use({
  baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
  ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}),
  permissions: ['camera', 'microphone'],
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});
test.skip(!LOGIN || !PASSWORD, 'set E2E_STUDENT_LOGIN and E2E_STUDENT_PASSWORD');

test(`existing course unaffected (COLLAB_ENABLED=${COLLAB_ON})`, async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  // Prompt 9 regression: the webcam bitrate an existing course records with.
  await page.addInitScript(() => {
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
  });
  const collabRequests: string[] = [];
  page.on('request', (r) => {
    // API and WebSocket paths only (not Vite's dev-mode /src/.../collab/ modules).
    if (/^\/(api\/)?collab\//.test(new URL(r.url()).pathname)) collabRequests.push(r.url());
  });

  await page.goto('/student.html');
  await page.getByPlaceholder('you@example.com or your login ID').fill(LOGIN!);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/student/);

  const health = await page.evaluate(async () => (await fetch('/api/collab/health')).status);
  expect(health).toBe(COLLAB_ON ? 200 : 404);

  const courseId = await page.evaluate(async (title) => {
    const res = await fetch('/api/enrollments/my', {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    const rows = (await res.json()) as Array<{ course: { id: string; title: string } }>;
    return rows.find((r) => r.course.title.startsWith(title))?.course.id;
  }, COURSE_TITLE);
  expect(courseId).toBeTruthy();

  // The normal course page makes only the collab status requests below.
  // Forget the test's own health probe.
  collabRequests.length = 0;
  await page.goto(`/student/courses/${courseId}`);
  const skip = page.getByRole('button', { name: 'Skip', exact: true });
  if (
    await skip.waitFor({ timeout: 8_000 }).then(
      () => true,
      () => false,
    )
  )
    await skip.click();
  if (!(await page.locator('.il-root').isVisible())) {
    await page.getByRole('button', { name: 'How Language Models See Text' }).click();
  }
  await expect(page.locator('.il-root')).toBeVisible();
  // Prompt 9: collab capture overrides never reach an existing course: 800 kbit/s.
  await expect
    .poll(
      () => page.evaluate(() => (window as unknown as { __recOpts: unknown[] }).__recOpts.length),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const recOpts = await page.evaluate(
    () => (window as unknown as { __recOpts: MediaRecorderOptions[] }).__recOpts,
  );
  expect(recOpts.every((o) => o.videoBitsPerSecond === 800_000)).toBe(true);
  // Since Prompt 3 the course page asks whether the course is collab: one
  // health check (404 while off) and, when on, the course context (404 for a
  // course that is not collab). Nothing else.
  const paths = [...new Set(collabRequests.map((u) => new URL(u).pathname))];
  const allowed = ['/api/collab/health', `/api/collab/courses/${courseId}/context`];
  expect(paths.every((p) => allowed.includes(p))).toBe(true);
  if (!COLLAB_ON) expect(paths).toEqual(['/api/collab/health']);

  // The collab route for a course that is not collab goes back to the course.
  await page.goto(`/student/collab/${courseId}`);
  await page.waitForURL(new RegExp(`/student/courses/${courseId}$`), { timeout: 15_000 });
  await expect(page.getByTestId('collab-course-stub')).toHaveCount(0);
  await expect(page.locator('.il-root')).toBeVisible();
});
