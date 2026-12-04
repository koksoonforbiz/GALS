/**
 * Collaborative project course, Prompt 6: group chat, attachments and
 * document comments, in two students' browsers plus the teacher's.
 *  - live messages, typing, presence, mentions, replies, reactions;
 *  - the same order for everyone when both send at once;
 *  - edit and delete (soft);
 *  - an image attached, pinned to the group's resources and inserted into the
 *    document; the teammate sees it;
 *  - a comment on selected text that stays on the same words while a
 *    teammate edits in front of it; reply and resolve;
 *  - unread count;
 *  - the teacher reads the chat on the staff door and removes a message.
 *
 * Needs the local stack (api with COLLAB_ENABLED=true, COLLAB_TICKET_SECRET
 * and, without ClamAV, COLLAB_ALLOW_UNSCANNED=true; apps/collab; Vite for both
 * doors), the demo seed, and E2E_BASE_URL, E2E_STAFF_URL, E2E_COLLAB_PASSWORD
 * (see collab-workspace.e2e.spec.ts).
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const STAFF_URL = process.env.E2E_STAFF_URL ?? 'http://localhost:5174';
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(240_000);
// The workspace has lesson sensing since Prompt 9 (webcam with the camera guard).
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

/** Document text without teammates' cursor labels. */
const docText = (p: Page) =>
  p.locator('.ProseMirror').evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[class*="caret"], [class*="cursor"]').forEach((n) => n.remove());
    return copy.textContent ?? '';
  });

const chat = (p: Page) => p.getByTestId('collab-chat');
const messageWith = (p: Page, text: string) =>
  chat(p).getByTestId('collab-chat-message').filter({ hasText: text });

async function sendChat(p: Page, text: string) {
  await chat(p).getByLabel('Message your group').fill(text);
  await chat(p).getByRole('button', { name: 'Send' }).click();
  await expect(messageWith(p, text)).toBeVisible();
}

test('chat, attachments, comments and staff removal', async ({ browser }) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const workspace = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await a.goto(workspace);
  await b.goto(workspace);
  const stamp = Date.now();

  // Presence: both online.
  await expect(chat(a).getByTestId('collab-chat-online')).toContainText('Demo Student 02', {
    timeout: 20_000,
  });

  // Typing indicator, then a live message with a mention.
  await chat(a).getByLabel('Message your group').pressSequentially('Hello @Demo', { delay: 30 });
  await expect(b.getByTestId('collab-typing')).toContainText('Demo Student 01 is typing', {
    timeout: 10_000,
  });
  await chat(a)
    .getByRole('listbox', { name: 'Mention a group member' })
    .getByRole('button', { name: 'Demo Student 02' })
    .click();
  await chat(a).getByLabel('Message your group').pressSequentially(`see the **plan** ${stamp}`);
  await chat(a).getByRole('button', { name: 'Send' }).click();
  const hello = `see the plan ${stamp}`;
  await expect(messageWith(b, hello)).toBeVisible({ timeout: 10_000 });
  await expect(messageWith(b, hello).locator('strong')).toHaveText('plan');
  await expect(messageWith(b, hello).getByText('@Demo Student 02')).toBeVisible();

  // Reply and reaction from B, seen by A.
  await messageWith(b, hello).hover();
  await messageWith(b, hello).getByRole('button', { name: 'Reply' }).click();
  await sendChat(b, `Agreed ${stamp}`);
  await expect(messageWith(a, `Agreed ${stamp}`)).toContainText(`Demo Student 01: Hello`);
  await messageWith(b, hello).hover();
  await messageWith(b, hello).getByRole('button', { name: 'React' }).click();
  await chat(b)
    .getByRole('group', { name: 'Choose a reaction' })
    .getByRole('button', { name: '👍' })
    .click();
  await expect(messageWith(a, hello).getByRole('button', { name: '👍 1' })).toBeVisible({
    timeout: 10_000,
  });

  // Both send at once: the same order for both.
  await Promise.all([
    (async () => {
      for (let i = 0; i < 3; i++) await sendChat(a, `A${i}-${stamp}`);
    })(),
    (async () => {
      for (let i = 0; i < 3; i++) await sendChat(b, `B${i}-${stamp}`);
    })(),
  ]);
  const orderOf = async (p: Page) => {
    await expect(
      chat(p)
        .getByTestId('collab-chat-body')
        .filter({ hasText: new RegExp(`^[AB]\\d-${stamp}$`) }),
    ).toHaveCount(6, { timeout: 10_000 });
    return chat(p)
      .getByTestId('collab-chat-body')
      .filter({ hasText: new RegExp(`^[AB]\\d-${stamp}$`) })
      .allTextContents();
  };
  expect(await orderOf(a)).toEqual(await orderOf(b));

  // Edit and delete (soft).
  await sendChat(a, `Typo here ${stamp}`);
  await messageWith(a, `Typo here ${stamp}`).hover();
  await messageWith(a, `Typo here ${stamp}`).getByRole('button', { name: 'Edit' }).click();
  await chat(a).getByLabel('Edit message').fill(`Fixed now ${stamp}`);
  await chat(a).getByRole('button', { name: 'Save' }).click();
  await expect(messageWith(b, `Fixed now ${stamp}`)).toContainText('(edited)', { timeout: 10_000 });
  a.once('dialog', (d) => void d.accept());
  await messageWith(a, `Fixed now ${stamp}`).hover();
  await messageWith(a, `Fixed now ${stamp}`).getByRole('button', { name: 'Delete' }).click();
  await expect(messageWith(b, `Fixed now ${stamp}`)).toHaveCount(0, { timeout: 10_000 });
  await expect(chat(b).getByText('message deleted').last()).toBeVisible();

  // Open a document in both browsers (new one for this run).
  const title = `Chat test ${stamp}`;
  await a.getByLabel('New document title').fill(title);
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });
  await b.reload();
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(b.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });

  // An image: attach, send, pin, insert into the document.
  await chat(a)
    .getByLabel('Attach files')
    .setInputFiles({ name: `chart-${stamp}.png`, mimeType: 'image/png', buffer: PNG });
  await expect(chat(a).getByTestId('collab-pending-attachment')).toContainText(
    `chart-${stamp}.png`,
    { timeout: 15_000 },
  );
  await sendChat(a, `Our chart ${stamp}`);
  const imgMsgB = messageWith(b, `Our chart ${stamp}`);
  await expect(imgMsgB.getByRole('img', { name: `chart-${stamp}.png` })).toBeVisible({
    timeout: 10_000,
  });
  await imgMsgB.getByRole('button', { name: 'Pin to resources' }).click();
  await expect(a.getByTestId('collab-pinned')).toContainText(`chart-${stamp}.png`, {
    timeout: 10_000,
  });
  await a.locator('.ProseMirror').click();
  await messageWith(a, `Our chart ${stamp}`)
    .getByRole('button', { name: 'Insert into document' })
    .click();
  await expect(b.locator('.ProseMirror').getByTestId('collab-doc-image')).toHaveCount(1, {
    timeout: 15_000,
  });

  // A comment on selected text.
  const quote = `market size ${stamp}`;
  await a.locator('.ProseMirror').click();
  await a.keyboard.press('Control+End');
  await a.keyboard.press('Enter');
  await a.keyboard.type(quote, { delay: 10 });
  await a.keyboard.press('Shift+Home');
  await a.getByTestId('collab-comment-button').click();
  const draft = a.getByTestId('collab-comment-draft');
  await expect(draft).toContainText(quote);
  await draft.getByRole('button', { name: 'Question' }).click();
  await draft.getByLabel('Add comment').fill('Question: where is this number from?');
  await draft.getByRole('button', { name: 'Add comment' }).click();
  const anchorA = a.locator('.ProseMirror .collab-comment-anchor');
  await expect(anchorA).toHaveText(quote, { timeout: 10_000 });

  // B edits in front of the commented words; the comment stays on them.
  await b.getByRole('tab', { name: 'Comments' }).click();
  await expect(b.getByTestId('collab-comment-thread')).toContainText('where is this number from?', {
    timeout: 10_000,
  });
  await b.locator('.ProseMirror .collab-comment-anchor').click();
  await b.keyboard.press('Home');
  await b.keyboard.type('Updated ', { delay: 20 });
  await expect.poll(() => docText(a), { timeout: 15_000 }).toContain(`Updated ${quote}`);
  await expect(anchorA).toHaveText(quote);

  // Reply and resolve.
  const threadB = b
    .getByTestId('collab-comment-thread')
    .filter({ hasText: 'where is this number from?' });
  await threadB.getByRole('button', { name: 'Reply' }).click();
  await threadB.getByRole('button', { name: 'Building on this' }).click();
  await threadB.getByLabel('Reply').fill('Building on this, it is from the dataset.');
  await threadB.getByRole('button', { name: 'Reply', exact: true }).last().click();
  await expect(threadB).toContainText('it is from the dataset');
  await threadB.getByRole('button', { name: 'Resolve' }).click();
  await expect(anchorA).toHaveCount(0, { timeout: 10_000 });

  // Unread count while B looks at the comments tab.
  await a.getByRole('tab', { name: /Group chat/ }).click();
  await sendChat(a, `Ping ${stamp}`);
  await expect(b.getByTestId('collab-unread')).toHaveText('1', { timeout: 10_000 });
  await b.getByRole('tab', { name: /Group chat/ }).click();
  await expect(b.getByTestId('collab-unread')).toHaveCount(0);

  // The teacher reads on the staff door and removes a message on request.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/collab/${courseId}/groups/${groupId}`);
  await expect(chat(t)).toContainText(`Ping ${stamp}`, { timeout: 20_000 });
  await expect(chat(t).getByLabel('Message your group')).toHaveCount(0);
  t.once('dialog', (d) => void d.accept('Personal data shared by mistake'));
  await messageWith(t, `Ping ${stamp}`).getByRole('button', { name: 'Remove message' }).click();
  await expect(messageWith(a, `Ping ${stamp}`)).toHaveCount(0, { timeout: 10_000 });
  await expect(chat(a).getByText('message removed by staff').last()).toBeVisible();
});
