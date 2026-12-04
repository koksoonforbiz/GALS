/**
 * Collaborative project course, Prompt 10: group pop-ups in the workspace.
 *  - weekly goal: the first member to open the workspace is asked; the
 *    teammate is not asked and sees the goal appear in the bar (pushed live);
 *  - milestone reflection right after a submission;
 *  - peer ratings: a reminder for a past-due milestone, every member rated,
 *    the reminder goes away; the teacher sees the ratings, the goal and the
 *    reflection under "Self-reports";
 *  - every pop-up shown is logged (AFFORDANCE_SHOWN) with the answers' events.
 * The meeting-log question needs an earlier session in the group, so it is
 * covered by collab-probes.integration.spec.ts.
 *
 * Each run creates its own project in the demo course (so the weekly goal is
 * fresh) and archives it at the end. Needs the local stack and demo seed:
 *   E2E_BASE_URL, E2E_STAFF_URL, E2E_COLLAB_PASSWORD (demo.collab01, 02, teacher)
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

type Activity = { action: string; metadata?: Record<string, unknown> };
const logs = new WeakMap<Page, Activity[]>();

async function signIn(browser: Browser, base: string, entry: string, login: string): Promise<Page> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 1280, height: 800 },
  });
  await ctx.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  await ctx.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      return key.startsWith('gals:eye-calibration-done:') ? '1' : get.call(this, key);
    };
  });
  const page = await ctx.newPage();
  // The activity events this page sends (plain JSON batches).
  const log: Activity[] = [];
  logs.set(page, log);
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/activity-log/batch')
      log.push(...((r.postDataJSON() as { events?: Activity[] } | null)?.events ?? []));
  });
  await page.goto(`${base}${entry}`);
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/(student|teacher)/, { timeout: 30_000 });
  return page;
}

const events = async (p: Page) => logs.get(p) ?? [];

test('weekly goal, reflection and peer ratings in the workspace; teacher sees the self-reports', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  const me = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('user')!).id as string);
  const [aId, bId] = [await me(a), await me(b)];
  const courseId = await a.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('token')}` };
    const rows = (await (await fetch('/api/enrollments/my', { headers: h })).json()) as Array<{
      course: { id: string; title: string };
    }>;
    return rows.find((r) => r.course.title === 'Collaborative Project (Demo)')!.course.id;
  });

  // A fresh project with a submitted-style milestone and a past-due one.
  const stamp = Date.now();
  const setup = await t.evaluate(
    async ({ courseId, aId, bId, stamp }) => {
      const h = {
        Authorization: `Bearer ${localStorage.getItem('token')}`,
        'Content-Type': 'application/json',
      };
      const post = async (url: string, body: unknown) => {
        const r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body) });
        if (!r.ok) throw new Error(`${url} ${r.status}`);
        return r.json();
      };
      const project = await post(`/api/collab/admin/courses/${courseId}/projects`, {
        title: `Pop-up test ${stamp}`,
      });
      const proposal = await post(`/api/collab/admin/projects/${project.id}/milestones`, {
        title: 'Proposal',
      });
      await post(`/api/collab/admin/projects/${project.id}/milestones`, {
        title: 'Data check',
        dueAt: new Date(Date.now() - 86_400_000).toISOString(),
      });
      const group = await post(`/api/collab/admin/projects/${project.id}/groups`, {
        name: 'Pop-up group',
      });
      await post(`/api/collab/admin/groups/${group.id}/members`, { userId: aId });
      await post(`/api/collab/admin/groups/${group.id}/members`, { userId: bId });
      return {
        projectId: project.id as string,
        proposalId: proposal.id as string,
        groupId: group.id as string,
      };
    },
    { courseId, aId, bId, stamp },
  );
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${setup.groupId}`;

  try {
    // The first member is asked for the weekly goal.
    await a.goto(url);
    const goalPopup = a.getByTestId('collab-popup-collab_group_goal');
    await expect(goalPopup).toBeVisible({ timeout: 30_000 });
    await expect(goalPopup).toContainText('What does your group want to get done this week?');

    // The teammate opens the workspace now: not asked, and sees "not set yet".
    await b.goto(url);
    await expect(b.getByTestId('collab-group-goal')).toContainText('not set yet', {
      timeout: 30_000,
    });
    await b.waitForTimeout(2000);
    await expect(b.getByTestId('collab-popup-collab_group_goal')).toHaveCount(0);

    const goal = `Agree on the recommendation ${stamp}`;
    await goalPopup.getByLabel("This week's group goal").fill(goal);
    await goalPopup.getByRole('button', { name: 'Save goal' }).click();
    await expect(goalPopup).toHaveCount(0);
    await expect(a.getByTestId('collab-group-goal')).toContainText(goal);
    // Pushed to the teammate without a reload.
    await expect(b.getByTestId('collab-group-goal')).toContainText(goal, { timeout: 15_000 });
    await expect(b.getByTestId('collab-group-goal')).toContainText('set by Demo Student 01');

    // The teammate changes the goal with Edit; the first member sees the new one.
    await b.getByTestId('collab-group-goal-edit').click();
    const edit = b.getByTestId('collab-popup-collab_group_goal');
    await expect(edit).toContainText("Change this week's group goal");
    await expect(edit.getByLabel("This week's group goal")).toHaveValue(goal);
    const goal2 = `${goal} and draft the summary`;
    await edit.getByLabel("This week's group goal").fill(goal2);
    await edit.getByRole('button', { name: 'Save goal' }).click();
    await expect(a.getByTestId('collab-group-goal')).toContainText(goal2, { timeout: 15_000 });
    await expect(a.getByTestId('collab-group-goal')).toContainText('set by Demo Student 02');

    // Peer ratings: the past-due milestone shows a reminder (never blocking).
    const reminder = a.getByTestId('collab-peer-rating-reminder').filter({ hasText: 'Data check' });
    await expect(reminder).toBeVisible();
    await reminder.click();
    const dialog = a.getByTestId('collab-peer-rating-dialog');
    await expect(dialog.getByTestId('collab-peer-rating-member')).toHaveCount(2);
    await expect(dialog).toContainText('(you)');
    await expect(dialog.getByTestId('collab-peer-rating-save')).toBeDisabled();
    for (const name of ['Demo Student 01', 'Demo Student 02']) {
      for (const c of [
        'Contribution to the work',
        'Quality of ideas',
        'Communication',
        'Reliability',
      ]) {
        await dialog.getByRole('button', { name: `${c}: 4 for ${name}`, exact: true }).click();
      }
    }
    await dialog.getByLabel('Comment for Demo Student 02').fill(`Clear charts ${stamp}`);
    await dialog.getByTestId('collab-peer-rating-save').click();
    await expect(dialog).toHaveCount(0);
    await expect(reminder).toHaveCount(0);
    // The teammate still has to rate.
    await expect(
      b.getByTestId('collab-peer-rating-reminder').filter({ hasText: 'Data check' }),
    ).toBeVisible();

    // Submit for the Proposal: a reflection pop-up follows.
    const docTitle = `Proposal draft ${stamp}`;
    await a.getByLabel('New document title').fill(docTitle);
    await a.getByRole('button', { name: 'New document' }).click();
    await a.getByTestId('collab-doc-tab').filter({ hasText: docTitle }).click();
    await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
      timeout: 30_000,
    });
    const proposal = a.getByTestId('collab-milestones').locator('li', { hasText: 'Proposal' });
    await proposal.getByRole('button', { name: /Submit (a document|again)/ }).click();
    await proposal.getByLabel('Document to submit').selectOption({ label: docTitle });
    await proposal.getByRole('button', { name: 'Submit', exact: true }).click();
    const reflection = a.getByTestId('collab-popup-collab_milestone_reflection');
    await expect(reflection).toBeVisible({ timeout: 15_000 });
    await expect(reflection).toContainText('Your group submitted Proposal');
    await reflection.getByLabel('What went well in your group?').fill(`We split the work ${stamp}`);
    await reflection.getByRole('button', { name: 'Save reflection' }).click();
    await expect(reflection).toHaveCount(0);
    // The submission opened peer ratings for the Proposal too.
    await expect(
      a.getByTestId('collab-peer-rating-reminder').filter({ hasText: 'Proposal' }),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Every pop-up shown and answered was logged.
    await expect
      .poll(async () => (await events(a)).map((e) => e.action), { timeout: 45_000 })
      .toEqual(
        expect.arrayContaining([
          'AFFORDANCE_SHOWN',
          'COLLAB_GROUP_GOAL_SET',
          'COLLAB_PEER_RATING_SUBMITTED',
          'COLLAB_REFLECTION_SUBMITTED',
        ]),
      );
    const shown = (await events(a))
      .filter((e) => e.action === 'AFFORDANCE_SHOWN')
      .map((e) => e.metadata?.affordance);
    expect(shown).toEqual(
      expect.arrayContaining([
        'collab_group_goal',
        'collab_peer_rating',
        'collab_milestone_reflection',
      ]),
    );
    const rated = (await events(a)).find((e) => e.action === 'COLLAB_PEER_RATING_SUBMITTED');
    expect(rated?.metadata).toMatchObject({
      groupId: setup.groupId,
      rateeCount: 2,
      withComments: 1,
    });
    expect(JSON.stringify(await events(a))).not.toContain(`Clear charts ${stamp}`); // scores and comments stay in the table

    // Teacher: Self-reports in the groups overview.
    await t.goto(`${STAFF_URL}/teacher/courses/${courseId}`);
    await t.getByRole('button', { name: 'Collaborative project' }).click();
    const row = t
      .getByTestId('collab-groups-overview')
      .locator('tr', { hasText: `Pop-up test ${stamp}` });
    await row.getByTestId('collab-open-self-reports').click();
    const reports = t.getByTestId('collab-self-reports');
    await expect(reports).toContainText(goal2, { timeout: 15_000 });
    await expect(reports).toContainText(`We split the work ${stamp}`);
    await expect(reports.getByTestId('collab-peer-ratings-table')).toContainText(
      `Clear charts ${stamp}`,
    );
    await expect(reports.getByTestId('collab-peer-ratings-table').locator('tbody tr')).toHaveCount(
      2,
    );
  } finally {
    await t.evaluate(async (projectId) => {
      const h = {
        Authorization: `Bearer ${localStorage.getItem('token')}`,
        'Content-Type': 'application/json',
      };
      await fetch(`/api/collab/admin/projects/${projectId}`, {
        method: 'PATCH',
        headers: h,
        body: JSON.stringify({ archived: true }),
      });
    }, setup.projectId);
  }
});
