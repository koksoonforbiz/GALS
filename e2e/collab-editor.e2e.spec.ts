/**
 * Collaborative project course, Prompt 4: the live shared editor.
 *  - three group members type at the same time and their documents converge;
 *  - one member goes offline, keeps editing, reconnects: nothing is lost;
 *  - a student of another group cannot open the workspace or get a ticket.
 *
 * Needs the local stack with COLLAB_ENABLED=true and the same
 * COLLAB_TICKET_SECRET for the api and apps/collab, the demo seed, and:
 *   E2E_BASE_URL          student door (Vite proxies /collab to apps/collab)
 *   E2E_COLLAB_PASSWORD   a password shared by demo.collab01, 02, 03 and 05
 *                         (signed-in accounts without forced change or 2FA;
 *                         set locally, never on a real server)
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
// The workspace has lesson sensing since Prompt 9 (webcam with the camera guard).
test.use({
  baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(180_000);

async function member(browser: Browser, login: string): Promise<Page> {
  const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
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
  await page.goto('/student.html');
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/student/, { timeout: 30_000 });
  return page;
}

async function groupOf(page: Page): Promise<{ courseId: string; groupId: string }> {
  return page.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('token')}` };
    const rows = (await (await fetch('/api/enrollments/my', { headers: h })).json()) as Array<{
      course: { id: string; title: string };
    }>;
    const courseId = rows.find((r) => r.course.title === 'Collaborative Project (Demo)')!.course.id;
    const home = await (await fetch(`/api/collab/courses/${courseId}/home`, { headers: h })).json();
    return { courseId, groupId: home.group.id };
  });
}

const editor = (p: Page) => p.locator('[data-testid="collab-doc-editor"] .ProseMirror');

/** Document text without the live cursor labels (each member sees the others' cursors). */
const docText = (p: Page) =>
  editor(p).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[class*="caret"], [class*="cursor"]').forEach((n) => n.remove());
    return copy.textContent ?? '';
  });

test('three members edit at once, offline edits merge, other groups are refused', async ({
  browser,
}) => {
  const [a, b, c] = await Promise.all(
    ['demo.collab01', 'demo.collab02', 'demo.collab03'].map((l) => member(browser, l)),
  );
  const { courseId, groupId } = await groupOf(a);

  // A document for this run.
  const title = `Live test ${Date.now()}`;
  await a.goto(`/student/collab/${courseId}/groups/${groupId}`);
  await a.getByLabel('New document title').fill(title);
  await a.getByRole('button', { name: 'New document' }).click();
  for (const p of [a, b, c]) {
    if (p !== a) await p.goto(`/student/collab/${courseId}/groups/${groupId}`);
    await p.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
    await expect(p.getByTestId('collab-doc-status')).toHaveText(/saved|Saving/, {
      timeout: 30_000,
    });
  }

  // Simultaneous typing, each member on a line of their own. (Three carets at
  // exactly the same spot can make one jump past a teammate's new text: the
  // editor binding remaps the caret on remote changes; see PROGRESS.md, Prompt 9.)
  await editor(a).click();
  await a.keyboard.type('line-1');
  await a.keyboard.press('Enter');
  await a.keyboard.type('line-2');
  await a.keyboard.press('Enter');
  await a.keyboard.type('line-3');
  for (const p of [b, c]) await expect(editor(p)).toContainText('line-3', { timeout: 20_000 });
  await Promise.all(
    [a, b, c].map(async (p, i) => {
      await editor(p)
        .locator('p')
        .filter({ hasText: `line-${i + 1}` })
        .click();
      await p.keyboard.press('End');
      await p.keyboard.type(` member${i + 1}-text`, { delay: 15 });
    }),
  );
  for (const p of [a, b, c]) {
    for (const i of [1, 2, 3])
      await expect(editor(p)).toContainText(`member${i}-text`, { timeout: 20_000 });
  }
  const texts = await Promise.all([a, b, c].map((p) => docText(p)));
  expect(new Set(texts).size).toBe(1);

  // Presence: everyone sees three people.
  await expect(a.getByTestId('collab-presence').locator('span')).toHaveCount(3, {
    timeout: 15_000,
  });

  // Offline editing, then reconnect: nothing lost.
  await c.context().setOffline(true);
  await c.evaluate(() => window.dispatchEvent(new Event('offline')));
  await editor(c).click();
  await c.keyboard.press('End');
  await c.keyboard.type(' offline-edit', { delay: 15 });
  await expect(editor(c)).toContainText('offline-edit');
  await expect(editor(a)).not.toContainText('offline-edit');
  await c.context().setOffline(false);
  await c.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(editor(a)).toContainText('offline-edit', { timeout: 60_000 });
  await expect(editor(b)).toContainText('offline-edit', { timeout: 20_000 });

  // Another group's student: no workspace, no ticket.
  const outsider = await member(browser, 'demo.collab05');
  await outsider.goto(`/student/collab/${courseId}/groups/${groupId}`);
  await expect(outsider.getByText('This workspace belongs to another group.')).toBeVisible({
    timeout: 15_000,
  });
  const docs = await a.evaluate(async (g) => {
    const r = await fetch(`/api/collab/groups/${g}/documents`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    return (await r.json()).documents as Array<{ id: string; title: string }>;
  }, groupId);
  const docId = docs.find((d) => d.title === title)!.id;
  const ticket = await outsider.evaluate(async (d) => {
    const r = await fetch(`/api/collab/documents/${d}/ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    return r.status;
  }, docId);
  expect(ticket).toBe(403);
});
