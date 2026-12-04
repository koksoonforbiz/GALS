/**
 * Collaborative project course, Prompt 5: the group workspace.
 *  - a member writes, submits the document for a milestone; a teammate sees
 *    the submission;
 *  - a dataset opens in the workspace viewer as a table;
 *  - the teacher sees the submission on the staff door and opens the group's
 *    workspace read-only.
 *
 * Needs the local stack (api with COLLAB_ENABLED=true and COLLAB_TICKET_SECRET,
 * apps/collab, Vite for both doors), the demo seed, and:
 *   E2E_BASE_URL          student door, E2E_STAFF_URL  staff door
 *   E2E_COLLAB_PASSWORD   shared local password of demo.collab01, 02 and
 *                         demo.collab.teacher (no forced change, no 2FA; local only)
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const STAFF_URL = process.env.E2E_STAFF_URL ?? 'http://localhost:5174';
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(180_000);
// The workspace has lesson sensing since Prompt 9 (webcam with the camera guard).
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

async function signIn(browser: Browser, base: string, entry: string, login: string): Promise<Page> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 1280, height: 800 },
  });
  await ctx.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  // Lesson sensing runs in the workspace since Prompt 9. This test is not about
  // eye tracking: treat calibration as already done (or skipped) this session,
  // as the app remembers after the learner skips it (collab-sensing covers the screen).
  await ctx.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      return key.startsWith('gals:eye-calibration-done:') ? '1' : get.call(this, key);
    };
  });
  const page = await ctx.newPage();
  // Group pop-ups (Prompt 10: weekly goal, meeting log) are not what this test
  // is about: close them whenever they appear (collab-prompts covers them).
  await page.addLocatorHandler(page.locator('[data-testid^="collab-popup-"]'), async (popup) => {
    await popup.getByRole('button', { name: 'Close the question' }).click();
  });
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
    return { courseId, groupId: home.group.id as string };
  });
}

test('submission, dataset viewer and the read-only teacher view', async ({ browser }) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const title = `Submission test ${Date.now()}`;
  const marker = `Our recommendation ${Date.now()}`;

  await a.goto(`${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`);
  await expect(a.getByTestId('collab-left-panel')).toBeVisible();
  await expect(a.getByTestId('collab-right-panel')).toBeVisible();
  await a.getByLabel('New document title').fill(title);
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });
  await a.locator('.ProseMirror').click();
  await a.keyboard.type(marker, { delay: 10 });
  await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 20_000,
  });
  await a.waitForTimeout(1500); // apps/collab writes its batch every 0.5 s

  // Submit for the first milestone.
  const firstMilestone = a.getByTestId('collab-milestones').locator('li').first();
  await firstMilestone.getByRole('button', { name: /Submit (a document|again)/ }).click();
  await firstMilestone.getByLabel('Document to submit').selectOption({ label: title });
  await firstMilestone.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(
    a.getByText('Submitted. Everyone in your group can see it below the milestone.'),
  ).toBeVisible();
  await expect(
    firstMilestone.getByTestId('collab-submission').filter({ hasText: title }),
  ).toBeVisible();

  // Dataset viewer.
  await a
    .getByTestId('collab-left-panel')
    .getByRole('button', { name: /Quarterly figures 2023 to 2026/ })
    .first()
    .click();
  await expect(a.getByTestId('collab-dataset-preview')).toBeVisible({ timeout: 15_000 });
  await expect(a.getByTestId('collab-dataset-preview').locator('th').first()).toHaveText('quarter');
  // The document tabs stay visible while a resource is open; a tab goes back to the document.
  await expect(a.getByTestId('collab-doc-tab').filter({ hasText: title })).toBeVisible();
  await a.getByTestId('collab-viewer-back').click();
  await expect(a.getByTestId('collab-resource-viewer')).toHaveCount(0);
  await a
    .getByTestId('collab-left-panel')
    .getByRole('button', { name: /Quarterly figures 2023 to 2026/ })
    .first()
    .click();
  await expect(a.getByTestId('collab-resource-viewer')).toBeVisible();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(a.getByTestId('collab-resource-viewer')).toHaveCount(0);
  await expect(a.locator('.ProseMirror')).toContainText(marker);

  // A teammate sees the submission.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(`${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`);
  await expect(
    b.getByTestId('collab-milestones').getByTestId('collab-submission').filter({ hasText: title }),
  ).toBeVisible({ timeout: 15_000 });

  // A document created by a teammate appears without reloading the page
  // (pushed live; the refresh button and the 30 s check are the fallbacks).
  await b.getByTestId('collab-doc-tab').first().waitFor();
  const second = `Pushed doc ${Date.now()}`;
  await a.getByLabel('New document title').fill(second);
  await a.getByRole('button', { name: 'New document' }).click();
  await expect(b.getByTestId('collab-doc-tab').filter({ hasText: second })).toBeVisible({
    timeout: 10_000,
  });
  await b.getByTestId('collab-doc-refresh').click();
  await expect(b.getByTestId('collab-doc-tab').filter({ hasText: second })).toBeVisible();

  // The teacher: submission in the overview, then the group's workspace read only.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/courses/${courseId}`);
  await t.getByRole('button', { name: 'Collaborative project' }).click();
  const overview = t.getByTestId('collab-groups-overview');
  await expect(overview).toContainText(title, { timeout: 15_000 });
  await overview.locator('tr', { hasText: 'Group A' }).getByTestId('collab-open-group').click();
  await expect(t.getByTestId('collab-workspace')).toHaveAttribute('data-access', 'read', {
    timeout: 15_000,
  });
  await expect(t.getByText('Read only')).toBeVisible();
  await expect(t.getByLabel('New document title')).toHaveCount(0);
  await t.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(t.locator('.ProseMirror')).toContainText(marker, { timeout: 30_000 });
  await expect(t.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'false');
  await expect(
    t.getByTestId('collab-milestones').getByRole('button', { name: /Submit/ }),
  ).toHaveCount(0);
});
