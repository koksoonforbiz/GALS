/**
 * Collaborative project course, Prompt 11: regression. With COLLAB_ENABLED=true
 * a student completes slides in the existing interactive prompting course
 * exactly as before: the gates, saves and auto-advance work, every activity
 * batch is stored, the page makes no collab request beyond the status checks,
 * and no collab pop-up or group bar ever appears.
 *
 * The full slide-type walk is e2e/interactive-lesson.e2e.spec.ts; run it with
 * the switch on as well (docs/collab/DEPLOY.md, regression step).
 *
 * Needs the local stack with the prompting course and the API started with
 * COLLAB_ENABLED=true:
 *   E2E_BASE_URL, E2E_STUDENT_LOGIN, E2E_STUDENT_PASSWORD, E2E_COLLAB_ENABLED=true
 */
import { test, expect, type Page } from '@playwright/test';

const LOGIN = process.env.E2E_STUDENT_LOGIN;
const PASSWORD = process.env.E2E_STUDENT_PASSWORD;
const COLLAB_ON = process.env.E2E_COLLAB_ENABLED === 'true';
const COURSE_TITLE = 'Advanced Prompt Engineering and AI Collaboration';

test.use({
  baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
  permissions: ['camera', 'microphone'],
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});
test.skip(!LOGIN || !PASSWORD, 'set E2E_STUDENT_LOGIN and E2E_STUDENT_PASSWORD');
test.skip(!COLLAB_ON, 'this regression runs with the collab switch on (E2E_COLLAB_ENABLED=true)');
test.setTimeout(120_000);

async function jumpTo(page: Page, slideKey: string) {
  const n = Number(slideKey.split('-')[1]);
  await page.getByLabel('Jump to slide').selectOption(String(n));
  await expect(page.locator(`[data-slide-key="${slideKey}"]`)).toBeVisible();
}

test('a slide lesson in an existing course completes as before with the collab switch on', async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  const collabRequests: string[] = [];
  const outcomes: string[] = [];
  page.on('request', (r) => {
    if (/^\/(api\/)?collab\//.test(new URL(r.url()).pathname)) collabRequests.push(r.url());
  });
  page.on('response', (res) => {
    if (res.url().includes('/api/activity-log/batch') && res.request().method() === 'POST')
      outcomes.push(String(res.status()));
  });

  await page.goto('/student.html');
  await page.getByPlaceholder('you@example.com or your login ID').fill(LOGIN!);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/student/);
  expect(await page.evaluate(async () => (await fetch('/api/collab/health')).status)).toBe(200);

  const courseId = await page.evaluate(async (title) => {
    const res = await fetch('/api/enrollments/my', {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    const rows = (await res.json()) as Array<{ course: { id: string; title: string } }>;
    return rows.find((r) => r.course.title.startsWith(title))?.course.id;
  }, COURSE_TITLE);
  expect(courseId).toBeTruthy();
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
  const goal = page.getByTestId('prompt-goal_card');
  if (
    await goal.waitFor({ timeout: 5_000 }).then(
      () => true,
      () => false,
    )
  )
    await goal.getByRole('button', { name: 'Close' }).click();
  if (!(await page.locator('.il-root').isVisible()))
    await page.getByRole('button', { name: 'How Language Models See Text' }).click();
  await expect(page.locator('.il-root')).toBeVisible();

  // think (s1-3): the gate holds, then save and auto-advance.
  await jumpTo(page, 's1-3');
  const think = page.getByPlaceholder('Write your prediction before reading on…');
  await think.fill('short');
  await page.getByRole('button', { name: 'Save prediction and continue' }).click();
  await expect(page.getByText('Write at least a sentence first.')).toBeVisible();
  await think.fill('Tokens are sub-word pieces, so counting letters is hard.');
  await page.getByRole('button', { name: 'Save prediction and continue' }).click();
  await expect(page.locator('[data-slide-key="s1-4"]')).toBeVisible();

  // reflect (s1-25): saved.
  await jumpTo(page, 's1-25');
  await page
    .getByPlaceholder('Write your reflection…')
    .fill('Collab regression: my view of tokens changed.');
  await page
    .getByPlaceholder('In my next real task, I will…')
    .fill('In my next real task I will count tokens first.');
  await page.getByRole('button', { name: 'Save reflection' }).click();
  await expect(page.locator('.il-root .status.ok')).toHaveText('Saved');

  // Nothing from the collab course shows on a lesson page.
  await expect(page.locator('[data-testid^="collab-popup-"]')).toHaveCount(0);
  await expect(page.getByTestId('collab-group-bar')).toHaveCount(0);

  // Leave the page so the buffer flushes; every batch is stored.
  await page.goto('/student/courses');
  await expect.poll(() => outcomes.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(outcomes.every((s) => s.startsWith('2'))).toBe(true);

  const paths = [...new Set(collabRequests.map((u) => new URL(u).pathname))];
  const allowed = ['/api/collab/health', `/api/collab/courses/${courseId}/context`];
  expect(paths.filter((p) => !allowed.includes(p))).toEqual([]);
});
