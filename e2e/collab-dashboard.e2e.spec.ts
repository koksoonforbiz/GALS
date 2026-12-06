/**
 * Collaborative project course: the teacher's group dashboard (PI request,
 * 6 December 2026).
 *  - a member writes in a new document, sends a chat message and asks the AI
 *    assistant (local stub) a question;
 *  - the teacher opens "Dashboard" from Groups at a glance;
 *  - Contribution: the six measures, the member in the table of measures,
 *    the new document with the member's share of its text;
 *  - Thinking process: the AI question and the chat message, the AI reply
 *    when shown, and filtering by another member hides them;
 *  - Action metrics: the chat message counted;
 *  - Sequence map: the member's lane has Write, Discuss and AI runs (with a
 *    hover card), the transitions table and common paths are shown;
 *  - a shorter period still shows today's work.
 *
 * Needs the local stack (API with COLLAB_AI_LOCAL_STUB=true) and demo seed:
 * E2E_BASE_URL, E2E_STAFF_URL, E2E_COLLAB_PASSWORD (demo.collab01, teacher).
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const STAFF_URL = process.env.E2E_STAFF_URL ?? 'http://localhost:5174';
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(300_000);
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

async function signIn(browser: Browser, base: string, entry: string, login: string): Promise<Page> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 1500, height: 950 },
  });
  await ctx.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  await ctx.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      return key.startsWith('gals:eye-calibration-done:') ? '1' : get.call(this, key);
    };
  });
  const page = await ctx.newPage();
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
    return {
      courseId,
      groupId: home.group.id as string,
      groupName: home.group.name as string,
      projectTitle: home.project.title as string,
    };
  });
}

test('group dashboard: contribution, thinking process, action metrics, sequence map', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId, groupName, projectTitle } = await demoGroup(a);
  await a.goto(`${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`);
  const stamp = Date.now();

  // Writing in a new document.
  const doc = `Dashboard doc ${stamp}`;
  await a.getByLabel('New document title').fill(doc);
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: doc }).click({ timeout: 15_000 });
  await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });
  await a.locator('.ProseMirror').click();
  await a.keyboard.type(`Our method section, drafted for the dashboard ${stamp}.`, { delay: 15 });
  await a.waitForTimeout(11_000); // the 10 s edit summary

  // A chat message.
  const chat = a.getByTestId('collab-chat');
  await chat.getByLabel('Message your group').fill(`Dash chat ${stamp}: I drafted the method`);
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(
    chat.getByTestId('collab-chat-message').filter({ hasText: `Dash chat ${stamp}` }),
  ).toBeVisible();

  // A question to the AI assistant.
  await a.getByRole('tab', { name: 'My AI assistant' }).click();
  const ai = a.getByTestId('collab-ai');
  await ai
    .getByLabel('Ask your AI assistant')
    .fill(`Dash AI ${stamp}: how should we test the claim?`);
  await ai.getByRole('button', { name: 'Ask' }).click();
  await expect(
    ai.getByTestId('collab-ai-assistant').filter({ hasText: `Dash AI ${stamp}` }),
  ).toContainText('local test reply', { timeout: 30_000 });
  // Activity events are sent in 30 s batches: send the queue now.
  await a.evaluate(async () => {
    const waits: Promise<void>[] = [];
    window.dispatchEvent(new CustomEvent('ats:activity-flush', { detail: waits }));
    await Promise.all(waits);
  });

  // The teacher opens the dashboard from Groups at a glance.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/courses/${courseId}`);
  await t.getByRole('button', { name: 'Collaborative project' }).click();
  await t
    .getByTestId('collab-groups-overview')
    .locator('tr', { hasText: groupName })
    .filter({ hasText: projectTitle })
    .first()
    .getByTestId('collab-open-dashboard')
    .click();
  await expect(t).toHaveURL(new RegExp(`/teacher/collab/${courseId}/groups/${groupId}/dashboard$`));
  const dash = t.getByTestId('collab-dashboard');
  await expect(dash.getByRole('heading', { level: 1 })).toHaveText(
    `${groupName}: group dashboard`,
    {
      timeout: 60_000,
    },
  );

  // Contribution.
  await expect(dash.getByTestId('collab-dash-measure')).toHaveCount(6);
  await expect(dash.getByTestId('collab-dash-table')).toContainText('Demo Student 01');
  const docRow = dash.getByTestId('collab-dash-doc').filter({ hasText: doc });
  await expect(docRow).toContainText(/\d+ characters now/);
  const share = docRow.locator('span[style*="flex-grow"]');
  await expect(share).toHaveCount(1);
  await share.hover();
  await expect(dash.getByTestId('collab-dash-tip')).toContainText('Demo Student 01');

  // Thinking process.
  await dash.getByRole('tab', { name: 'Thinking process' }).click();
  const thoughts = dash.getByTestId('collab-dash-thought');
  await expect(thoughts.filter({ hasText: `Dash AI ${stamp}` })).toHaveAttribute(
    'data-kind',
    'ai_question',
  );
  await expect(thoughts.filter({ hasText: `Dash chat ${stamp}` })).toHaveAttribute(
    'data-kind',
    'chat',
  );
  await expect(
    thoughts.filter({ hasText: 'local test reply' }).filter({ hasText: `Dash AI ${stamp}` }),
  ).toHaveCount(0);
  await dash.getByText(/^AI replies \(/).click();
  await expect(
    thoughts
      .filter({ hasText: 'local test reply' })
      .filter({ hasText: `Dash AI ${stamp}` })
      .first(),
  ).toHaveAttribute('data-kind', 'ai_reply');
  await dash.getByLabel('Member').selectOption({ label: 'Demo Student 02' });
  await expect(thoughts.filter({ hasText: `Dash AI ${stamp}` })).toHaveCount(0);
  await dash.getByLabel('Member').selectOption({ label: 'Everyone' });
  await dash.getByLabel('Search the text').fill(`Dash chat ${stamp}`);
  await expect(thoughts).toHaveCount(1);

  // Action metrics.
  await dash.getByRole('tab', { name: 'Action metrics' }).click();
  const chatRow = dash
    .getByTestId('collab-dash-actions')
    .locator('tr[data-action="COLLAB_CHAT_MESSAGE_SENT"]');
  const total = Number((await chatRow.locator('td').last().innerText()).replace(/,/g, ''));
  expect(total).toBeGreaterThan(0);

  // Sequence map (today's lanes).
  await dash.getByRole('tab', { name: 'Sequence map' }).click();
  const lanes = dash.getByTestId('collab-dash-lanes');
  await expect(lanes).toBeVisible();
  const mine = lanes.locator('g[data-member]').first();
  for (const cat of ['Write', 'Discuss', 'AI'])
    await expect(mine.locator(`rect[data-category="${cat}"]`).first()).toBeAttached();
  await mine.locator('rect[data-category="AI"]').last().hover({ force: true });
  const laneTip = dash.getByTestId('collab-dash-tip');
  await expect(laneTip).toContainText('Demo Student 01');
  await expect(laneTip).toContainText(/AI\s\d/);
  await expect(dash.getByTestId('collab-dash-transitions')).toBeVisible();
  await expect(dash.getByTestId('collab-dash-paths').locator('li').first()).toContainText('times');

  // A shorter period still shows today's work.
  await dash.getByLabel('Period', { exact: true }).selectOption({ label: 'Last 24 hours' });
  await dash.getByRole('tab', { name: 'Thinking process' }).click();
  await expect(thoughts.filter({ hasText: `Dash AI ${stamp}` })).toHaveCount(1, {
    timeout: 30_000,
  });
});
