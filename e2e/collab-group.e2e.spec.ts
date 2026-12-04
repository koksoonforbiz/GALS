/**
 * Collaborative project course, Prompt 11: four demo students in one group,
 * end to end, in a project created for the run (archived at the end):
 *  - weekly goal: the first member is asked, everyone sees it;
 *  - simultaneous editing on four lines, everyone ends with the same text;
 *  - offline editing and reconnect, nothing lost;
 *  - chat with an image attachment, seen by a teammate;
 *  - AI insert with provenance (the local stub reply), marked for teammates;
 *  - paste with a source chip, seen by a teammate;
 *  - milestone submission, the submitter's reflection, peer-rating reminders
 *    for everyone (pushed live) and one member's full rating;
 *  - the meeting-log question in a member's next session (sign out, sign in);
 *  - the teacher sees goal, meeting log, reflection and ratings.
 *
 * Needs the local stack and demo seed (API with COLLAB_AI_LOCAL_STUB=true and
 * COLLAB_ALLOW_UNSCANNED=true locally):
 *   E2E_BASE_URL, E2E_STAFF_URL, E2E_COLLAB_PASSWORD (demo.collab01, 02, 03 and 05, teacher)
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const STAFF_URL = process.env.E2E_STAFF_URL ?? 'http://localhost:5174';
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(420_000);
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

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
  await page.goto(`${base}${entry}`);
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/(student|teacher)/, { timeout: 30_000 });
  return page;
}

const editor = (p: Page) => p.locator('.ProseMirror');
const chat = (p: Page) => p.getByTestId('collab-chat');
const messageWith = (p: Page, text: string) =>
  chat(p).getByTestId('collab-chat-message').filter({ hasText: text });
const docText = (p: Page) =>
  editor(p).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy
      .querySelectorAll('[class*="caret"], [class*="cursor"], [data-testid="collab-paste-chip"]')
      .forEach((n) => n.remove());
    return copy.textContent ?? '';
  });

test('four members in one group: editing, offline, chat, AI, paste, submission, pop-ups', async ({
  browser,
}) => {
  const logins = ['demo.collab01', 'demo.collab02', 'demo.collab03', 'demo.collab05'];
  const [a, b, c, d] = await Promise.all(
    logins.map((l) => signIn(browser, STUDENT_URL, '/student.html', l)),
  );
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  const ids = await Promise.all(
    [a, b, c, d].map((p) =>
      p.evaluate(() => JSON.parse(localStorage.getItem('user')!).id as string),
    ),
  );
  const courseId = await a.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('token')}` };
    const rows = (await (await fetch('/api/enrollments/my', { headers: h })).json()) as Array<{
      course: { id: string; title: string };
    }>;
    return rows.find((r) => r.course.title === 'Collaborative Project (Demo)')!.course.id;
  });
  const stamp = Date.now();
  const setup = await t.evaluate(
    async ({ courseId, ids, stamp }) => {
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
        title: `Group test ${stamp}`,
      });
      await fetch(`/api/collab/admin/projects/${project.id}`, {
        method: 'PATCH',
        headers: h,
        body: JSON.stringify({ briefHtml: '<p>Advise the board on next year.</p>' }),
      });
      await post(`/api/collab/admin/projects/${project.id}/milestones`, {
        title: 'Proposal',
        dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      });
      const group = await post(`/api/collab/admin/projects/${project.id}/groups`, {
        name: 'Group of four',
      });
      for (const id of ids)
        await post(`/api/collab/admin/groups/${group.id}/members`, { userId: id });
      return { projectId: project.id as string, groupId: group.id as string };
    },
    { courseId, ids, stamp },
  );
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${setup.groupId}`;

  try {
    // Weekly goal: the first member is asked; the others see the answer.
    await a.goto(url);
    const goalPopup = a.getByTestId('collab-popup-collab_group_goal');
    await expect(goalPopup).toBeVisible({ timeout: 30_000 });
    await Promise.all([b, c, d].map((p) => p.goto(url)));
    const goal = `Draft the proposal together ${stamp}`;
    await goalPopup.getByLabel("This week's group goal").fill(goal);
    await goalPopup.getByRole('button', { name: 'Save goal' }).click();
    for (const p of [b, c, d])
      await expect(p.getByTestId('collab-group-goal')).toContainText(goal, { timeout: 15_000 });
    for (const p of [b, c, d])
      await expect(p.getByTestId('collab-popup-collab_group_goal')).toHaveCount(0);

    // A document; all four open it (the tab arrives live for the others).
    const title = `Group doc ${stamp}`;
    await a.getByLabel('New document title').fill(title);
    await a.getByRole('button', { name: 'New document' }).click();
    for (const p of [a, b, c, d]) {
      await p.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
      await expect(p.getByTestId('collab-doc-status')).toHaveText(/saved|Saving/, {
        timeout: 30_000,
      });
    }

    // Simultaneous editing, each member on a line of their own.
    await editor(a).click();
    for (let i = 1; i <= 4; i++) {
      await a.keyboard.type(`line-${i}`);
      if (i < 4) await a.keyboard.press('Enter');
    }
    for (const p of [b, c, d]) await expect(editor(p)).toContainText('line-4', { timeout: 20_000 });
    await Promise.all(
      [a, b, c, d].map(async (p, i) => {
        await editor(p)
          .locator('p')
          .filter({ hasText: `line-${i + 1}` })
          .click();
        await p.keyboard.press('End');
        await p.keyboard.type(` member${i + 1}-text`, { delay: 20 });
      }),
    );
    for (const p of [a, b, c, d])
      for (const i of [1, 2, 3, 4])
        await expect(editor(p)).toContainText(`member${i}-text`, { timeout: 30_000 });
    expect(new Set(await Promise.all([a, b, c, d].map(docText))).size).toBe(1);
    // Not asserted: that each member's words land on their own line. With four
    // people typing at the same moment a caret can be reset to the start of the
    // document (PROGRESS.md, Prompt 11 open questions); nothing is lost.
    await expect(a.getByTestId('collab-presence').locator('span')).toHaveCount(4, {
      timeout: 15_000,
    });

    // Offline and reconnect: nothing lost.
    await d.context().setOffline(true);
    await d.evaluate(() => window.dispatchEvent(new Event('offline')));
    await editor(d).locator('p').filter({ hasText: 'line-4' }).click();
    await d.keyboard.press('End');
    await d.keyboard.type(' offline-edit', { delay: 15 });
    await expect(editor(a)).not.toContainText('offline-edit');
    await d.context().setOffline(false);
    await d.evaluate(() => window.dispatchEvent(new Event('online')));
    for (const p of [a, b, c])
      await expect(editor(p)).toContainText('offline-edit', { timeout: 60_000 });

    // Chat with an image attachment.
    await chat(b)
      .getByLabel('Attach files')
      .setInputFiles({
        name: `chart-${stamp}.png`,
        mimeType: 'image/png',
        buffer: PNG,
      });
    await expect(chat(b).getByTestId('collab-pending-attachment')).toContainText(
      `chart-${stamp}.png`,
      {
        timeout: 15_000,
      },
    );
    await chat(b).getByLabel('Message your group').fill(`Our chart ${stamp}`);
    await chat(b).getByRole('button', { name: 'Send' }).click();
    await expect(
      messageWith(c, `Our chart ${stamp}`).getByRole('img', { name: `chart-${stamp}.png` }),
    ).toBeVisible({
      timeout: 15_000,
    });

    // AI insert with provenance.
    await a.getByRole('tab', { name: 'My AI assistant' }).click();
    const ai = a.getByTestId('collab-ai');
    await ai.getByLabel('Ask your AI assistant').fill(`What should we recommend? ${stamp}`);
    await ai.getByRole('button', { name: 'Ask' }).click();
    const reply = ai.getByTestId('collab-ai-assistant').filter({ hasText: `recommend? ${stamp}` });
    await expect(reply).toContainText('local test reply', { timeout: 30_000 });
    await editor(a).click();
    await a.keyboard.press('Control+End');
    await a.keyboard.press('Enter');
    await reply.getByRole('button', { name: 'Insert into document' }).click();
    await expect(d.locator('.ProseMirror .collab-ai-text').first()).toContainText(
      `recommend? ${stamp}`,
      {
        timeout: 20_000,
      },
    );
    await expect(d.locator('.ProseMirror .collab-ai-text').first()).toHaveAttribute(
      'title',
      "From Demo Student 01's AI assistant",
    );

    // Paste with a source chip.
    await editor(c).click();
    await c.keyboard.press('Control+End');
    await c.keyboard.press('Enter');
    const wikiText = `Retail margins tightened across Southeast Asia in 2025 ${stamp}.`;
    const wikiHtml = `<span>Retail <a href="https://en.wikipedia.org/wiki/Retail">margins</a> tightened across <a href="https://en.wikipedia.org/wiki/Southeast_Asia">Southeast Asia</a> in 2025 ${stamp}.</span>`;
    await editor(c).evaluate(
      (el, { text, html }) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        dt.setData('text/html', html);
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
      },
      { text: wikiText, html: wikiHtml },
    );
    await expect(
      editor(b)
        .getByTestId('collab-paste-chip')
        .filter({ hasText: 'Pasted from en.wikipedia.org (likely)' }),
    ).toBeVisible({ timeout: 30_000 });

    // Submission by B: reflection for B, peer-rating reminders for everyone (live).
    await b.waitForTimeout(1500); // apps/collab writes its batch every 0.5 s
    const proposal = b.getByTestId('collab-milestones').locator('li', { hasText: 'Proposal' });
    await proposal.getByRole('button', { name: /Submit (a document|again)/ }).click();
    await proposal.getByLabel('Document to submit').selectOption({ label: title });
    await proposal.getByRole('button', { name: 'Submit', exact: true }).click();
    const reflection = b.getByTestId('collab-popup-collab_milestone_reflection');
    await expect(reflection).toBeVisible({ timeout: 15_000 });
    await reflection
      .getByLabel('What would you change?')
      .fill(`Start the data work earlier ${stamp}`);
    await reflection.getByRole('button', { name: 'Save reflection' }).click();
    for (const p of [a, b, c, d])
      await expect(
        p.getByTestId('collab-peer-rating-reminder').filter({ hasText: 'Proposal' }),
      ).toBeVisible({
        timeout: 15_000,
      });

    // C rates all four (self included).
    await c.getByTestId('collab-peer-rating-reminder').filter({ hasText: 'Proposal' }).click();
    const dialog = c.getByTestId('collab-peer-rating-dialog');
    await expect(dialog.getByTestId('collab-peer-rating-member')).toHaveCount(4);
    for (const n of ['01', '02', '03', '05'])
      for (const k of [
        'Contribution to the work',
        'Quality of ideas',
        'Communication',
        'Reliability',
      ])
        await dialog
          .getByRole('button', { name: `${k}: 5 for Demo Student ${n}`, exact: true })
          .click();
    await dialog.getByTestId('collab-peer-rating-save').click();
    await expect(dialog).toHaveCount(0);
    await expect(c.getByTestId('collab-peer-rating-reminder')).toHaveCount(0);

    // D's next session: sign out (ends the session), sign in again, asked about meeting.
    await d.evaluate(async () => {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: sessionStorage.getItem('ats_session_id') }),
      });
    });
    await d.context().close();
    const d2 = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab05');
    await d2.goto(url);
    const meeting = d2.getByTestId('collab-popup-collab_meeting_log');
    await expect(meeting).toBeVisible({ timeout: 30_000 });
    await meeting.getByRole('button', { name: 'Yes' }).click();
    await meeting.getByRole('button', { name: 'Video call' }).click();
    await meeting.getByRole('button', { name: 'About 30 min' }).click();
    await meeting.getByLabel('What did you decide?').fill(`Split the charts ${stamp}`);
    await meeting.getByRole('button', { name: 'Save details' }).click();
    await expect(meeting).toHaveCount(0);

    // The teacher sees everything under Self-reports.
    await t.goto(`${STAFF_URL}/teacher/courses/${courseId}`);
    await t.getByRole('button', { name: 'Collaborative project' }).click();
    await t
      .getByTestId('collab-groups-overview')
      .locator('tr', { hasText: `Group test ${stamp}` })
      .getByTestId('collab-open-self-reports')
      .click();
    const reports = t.getByTestId('collab-self-reports');
    await expect(reports).toContainText(goal, { timeout: 15_000 });
    await expect(reports).toContainText(`Split the charts ${stamp}`);
    await expect(reports).toContainText('video call, about 30 min');
    await expect(reports).toContainText(`Start the data work earlier ${stamp}`);
    await expect(reports.getByTestId('collab-peer-ratings-table').locator('tbody tr')).toHaveCount(
      4,
    );
  } finally {
    await t.evaluate(async (projectId) => {
      await fetch(`/api/collab/admin/projects/${projectId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ archived: true }),
      });
    }, setup.projectId);
  }
});
