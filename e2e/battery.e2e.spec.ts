/**
 * End-to-end: the battery pre-test in the browser, the assessment lock and
 * the contamination flags (docs/assessment/IMPLEMENTATION_PLAN.md, Phase 3).
 *
 *   pnpm --filter @ats/api run seed:battery-placeholders   # once
 *   pnpm --filter @ats/api run seed:battery-e2e-local      # fresh student each run
 *   E2E_BASE_URL=http://localhost:5176 dotenv -e apps/api/.env.battery-e2e.local -- \
 *     npx playwright test e2e/battery.e2e.spec.ts
 *
 * Skipped without the E2E_* variables. Uses Chromium's fake camera.
 */
import { execFileSync } from 'child_process';
import { test, expect, type Page } from '@playwright/test';
import { loginStudent } from './puzzles.helpers';

const env = process.env;
const PG = env.E2E_PG_CONTAINER ?? 'gals-milestone-1-monorepo-postgres-1';
const DB = env.E2E_PG_DB ?? 'ats_db';
const DB_USER = env.E2E_PG_USER ?? 'ats_user';
test.use({
  baseURL: env.E2E_BASE_URL ?? 'http://localhost:5176',
  permissions: ['camera', 'microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  actionTimeout: 30_000,
});
test.describe.configure({ retries: 0 }); // a learner cannot be reset: reseed for each run
test.skip(
  !env.E2E_STUDENT_LOGIN || !env.E2E_COURSE_ID,
  'set the E2E_* variables from apps/api/.env.battery-e2e.local',
);

function sql(q: string): string {
  return execFileSync(
    'wsl',
    ['-e', 'docker', 'exec', PG, 'psql', '-U', DB_USER, '-d', DB, '-At', '-c', q],
    {
      encoding: 'utf8',
    },
  ).trim();
}

/** Call the API as the signed-in learner (the app keeps its token in localStorage). */
const call = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ({ method, path, body }) => {
      const r = await fetch(`/api${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('token')}`,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: r.status, body: (await r.json().catch(() => ({}))) as { code?: string } };
    },
    { method, path, body },
  );

test('pre-test: age, practice, every item, lock on, flags, declaration, submit, lock off', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const course = env.E2E_COURSE_ID!;
  await loginStudent(page, env.E2E_STUDENT_LOGIN!, env.E2E_STUDENT_PASSWORD!);
  await page.goto(`/student/courses/${course}/battery/pre`);

  // No EF answer yet: the age is required.
  await page.getByLabel('Before you start: how old are you?').fill('33');
  await page.getByRole('button', { name: 'Continue' }).click();

  // Practice question (not saved), then the items.
  await expect(page.getByText('Practice question (not saved)')).toBeVisible();
  await page.getByRole('button', { name: 'Start the questions' }).click();
  await expect(page.getByText('Question 1 of 19')).toBeVisible();
  // No timer anywhere on the page.
  await expect(page.locator('[data-testid="battery"]')).not.toContainText(/\d+:\d\d/);

  // The lock: course pages bounce back here; AI help and content refuse.
  await page.goto(`/student/courses/${course}`);
  await page.waitForURL(new RegExp(`/battery/pre$`));
  await expect(page.getByTestId('prompt-goal_card')).toHaveCount(0);
  for (const [m, p] of [
    ['POST', '/learning-interventions/chat'],
    ['POST', '/prompt-lab/run'],
    ['POST', '/nudges/evaluate'],
  ] as const) {
    const r = await call(page, m, p, { courseId: course, message: 'help' });
    expect([p, r.status, r.body.code]).toEqual([p, 403, 'BATTERY_LOCKED']);
  }

  // Resumed: same attempt, no practice question again.
  await expect(page.getByTestId('battery-instructions')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Question 1 of 19')).toBeVisible();

  // A hidden tab for 11 s and a long paste, on the battery page.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(11_000);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    const dt = new DataTransfer();
    dt.setData('text/plain', 'x'.repeat(80));
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  });

  // Answer every item: the first option or step order, a confidence; one "haven't learned".
  for (let i = 0; i < 19; i++) {
    await expect(page.getByText(`Question ${i + 1} of 19`)).toBeVisible();
    const card = page.locator('[data-format]');
    const format = await card.getAttribute('data-format');
    if (i === 2) {
      await page.getByLabel("I haven't learned this yet").check();
    } else if (format === 'SELECT') {
      await card.getByRole('radio').first().check();
    } else if (format === 'VERIFY') {
      await card.getByRole('radio', { name: 'Not correct' }).check();
      await card
        .getByRole('group', { name: 'Which reason fits best?' })
        .getByRole('radio')
        .nth(2)
        .check();
    }
    await card.getByRole('radio', { name: /3 Fairly sure/ }).check();
    await page.getByRole('button', { name: 'Next' }).click();
  }

  // Self-declaration, review, confirmed submit.
  await expect(page.getByTestId('battery-declaration')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await page.getByRole('radio', { name: 'No', exact: true }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('battery-review')).toContainText('Every question has an answer.');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.getByRole('button', { name: 'Yes, submit' }).click();
  await expect(page.getByTestId('battery-submitted')).toBeVisible();
  // No score or feedback.
  await expect(page.getByTestId('battery-submitted')).not.toContainText(/score|correct|%/i);

  // The lock is off: the course page stays, and help answers again.
  await page.getByRole('link', { name: 'Continue' }).click();
  await page.waitForURL(new RegExp(`/student/courses/${course}$`));
  const chat = await call(page, 'POST', '/learning-interventions/chat', {
    courseId: course,
    message: 'hi',
  });
  expect(chat.body.code).not.toBe('BATTERY_LOCKED');

  // What was stored.
  const sid = env.E2E_STUDENT_ID!;
  const row = sql(
    `select a.status, a.declaration, a.item_count, (a.flags->>'hiddenOver10s'), (a.flags->>'pastesOver50'), s.age_years, s.age_source
       from battery_attempts a join battery_assignments s on s.id = a.assignment_id where a.student_id = '${sid}'`,
  );
  expect(row).toBe('SUBMITTED|NO|19|1|1|33|BATTERY');
  const resp = sql(
    `select count(*), count(*) filter (where r.ihlty), count(*) filter (where r.confidence = 3),
            count(*) filter (where r.first_shown_at is not null), count(*) filter (where r.active_ms > 0)
       from battery_responses r join battery_deliveries d on d.id = r.delivery_id
       join battery_attempts a on a.id = d.attempt_id where a.student_id = '${sid}'`,
  );
  expect(resp).toBe('19|1|19|19|19');
  const events = sql(
    `select action, count(*) from activity_logs where user_id = '${sid}' and action::text like 'BATTERY_%' group by 1 order by 1`,
  );
  for (const a of [
    'BATTERY_DECLARATION',
    'BATTERY_ITEM_ANSWERED',
    'BATTERY_ITEM_EXITED',
    'BATTERY_ITEM_SHOWN',
    'BATTERY_LOCK_BLOCKED',
    'BATTERY_OPENED',
    'BATTERY_SUBMITTED',
  ])
    expect(events).toContain(a);
});
