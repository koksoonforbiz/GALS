/**
 * Collaborative project course, Prompt 7: the private AI assistant.
 *  - a student asks with the open document and an opened dataset as context;
 *  - the reply is inserted into the document (marked as AI text; a teammate's
 *    typing inside it is not marked), shared to the chat, and a pasted copy
 *    is matched;
 *  - the teammate cannot see the conversation; the teacher reads it on the
 *    staff door and sets the daily cap.
 *
 * Needs the local stack as for collab-chat.e2e.spec.ts, with the API started
 * with COLLAB_AI_LOCAL_STUB=true (fixed replies, no model, no cost).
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

const docText = (p: Page) =>
  p.locator('.ProseMirror').evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[class*="caret"], [class*="cursor"]').forEach((n) => n.remove());
    return copy.textContent ?? '';
  });

test('private assistant: grounded reply, insert, share, paste match, privacy and staff view', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const workspace = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  await a.goto(workspace);

  // A document for this run, and an opened dataset.
  const title = `AI test ${stamp}`;
  await a.getByLabel('New document title').fill(title);
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });
  await a.locator('.ProseMirror').click();
  await a.keyboard.type(`Intro ${stamp}.`, { delay: 10 });
  await a
    .getByTestId('collab-left-panel')
    .getByRole('button', { name: /Quarterly figures 2023 to 2026/ })
    .first()
    .click();
  await expect(a.getByTestId('collab-dataset-preview')).toBeVisible({ timeout: 15_000 });
  await a.getByTestId('collab-viewer-back').click();

  // Ask.
  await a.getByRole('tab', { name: 'My AI assistant' }).click();
  const ai = a.getByTestId('collab-ai');
  await expect(ai).toContainText('your teammates cannot see this conversation');
  await expect(ai).toContainText(`document “${title}”`);
  await expect(ai).toContainText('Quarterly figures 2023 to 2026');
  await ai.getByLabel('Ask your AI assistant').fill(`What does revenue show? ${stamp}`);
  await ai.getByRole('button', { name: 'Ask' }).click();
  const reply = ai.getByTestId('collab-ai-assistant').filter({ hasText: `revenue show? ${stamp}` });
  await expect(reply).toContainText('local test reply', { timeout: 30_000 });
  await expect(reply).toContainText(`Document: ${title}`);
  await expect(reply).toContainText('Resource: Quarterly figures 2023 to 2026');

  // Insert at the end of the document: marked as AI text.
  await a.locator('.ProseMirror').click();
  await a.keyboard.press('Control+End');
  await a.keyboard.press('Enter');
  await reply.getByRole('button', { name: 'Insert into document' }).click();
  await expect(ai).toContainText('Inserted into the document.');
  const aiText = a.locator('.ProseMirror .collab-ai-text');
  await expect(aiText.first()).toContainText(`revenue show? ${stamp}`);
  await expect(aiText.first()).toHaveAttribute('title', "From Demo Student 01's AI assistant");

  // The teammate sees it; typing inside AI text is not marked as AI.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(workspace);
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(b.locator('.ProseMirror .collab-ai-text').first()).toContainText(
    'local test reply',
    { timeout: 30_000 },
  );
  await b
    .locator('.ProseMirror .collab-ai-text')
    .first()
    .click({ position: { x: 20, y: 5 } });
  await b.keyboard.type('HUMAN', { delay: 20 });
  await expect.poll(() => docText(a), { timeout: 15_000 }).toContain('HUMAN');
  const marked = await a.locator('.ProseMirror .collab-ai-text').allTextContents();
  expect(marked.join('')).not.toContain('HUMAN');

  // The teammate's assistant is their own: empty.
  await b.getByRole('tab', { name: 'My AI assistant' }).click();
  await expect(b.getByTestId('collab-ai')).not.toContainText(`revenue show? ${stamp}`);

  // Share to chat.
  await reply.getByRole('button', { name: 'Share to chat' }).click();
  await expect(ai).toContainText('Shared to the group chat.');
  await b.getByRole('tab', { name: /Group chat/ }).click();
  await expect(
    b
      .getByTestId('collab-chat')
      .getByTestId('collab-chat-message')
      .filter({ hasText: `revenue show? ${stamp}` }),
  ).toContainText('From my AI assistant:', { timeout: 10_000 });

  // Paste a copy of the reply into the document: matched on the server.
  const replyText = (await reply.locator('p').first().textContent()) ?? '';
  await a.locator('.ProseMirror').click();
  await a.keyboard.press('Control+End');
  const matched = a.waitForResponse(
    (r) => r.url().includes('/pastes') && r.request().method() === 'POST',
  );
  await a.locator('.ProseMirror').evaluate((el, text) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, replyText);
  expect((await (await matched).json()).paste).toMatchObject({ method: 'own_ai' });
  await expect(
    a
      .locator('.ProseMirror')
      .getByTestId('collab-paste-chip')
      .filter({ hasText: 'From my AI assistant' }),
  ).toBeVisible({ timeout: 15_000 });

  // Staff door: the teacher reads the conversation and sets the cap.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/collab/${courseId}/groups/${groupId}`);
  await t.getByRole('tab', { name: 'My AI assistant' }).click();
  const staff = t.getByTestId('collab-ai-staff');
  await staff.getByLabel('Member').selectOption({
    label:
      (await staff
        .getByLabel('Member')
        .locator('option', { hasText: 'Demo Student 01' })
        .textContent()) ?? '',
  });
  await expect(staff).toContainText(`revenue show? ${stamp}`, { timeout: 15_000 });
  await t.goto(`${STAFF_URL}/teacher/courses/${courseId}`);
  await t.getByRole('button', { name: 'Collaborative project' }).click();
  const capBox = t.getByTestId('collab-ai-cap-setting');
  const cap = String(800 + (stamp % 100));
  await capBox.getByLabel('AI questions per student per day').fill(cap);
  await capBox.getByRole('button', { name: 'Save' }).click();
  await a.reload();
  await a.getByRole('tab', { name: 'My AI assistant' }).click();
  await expect(a.getByTestId('collab-ai-cap')).toContainText(`of ${cap} questions left today`, {
    timeout: 15_000,
  });
  await capBox.getByLabel('AI questions per student per day').fill('');
  await capBox.getByRole('button', { name: 'Save' }).click();
  // Saved: the field now matches the stored value, so Save is disabled again.
  await expect(capBox.getByRole('button', { name: 'Save' })).toBeDisabled({ timeout: 10_000 });
});
