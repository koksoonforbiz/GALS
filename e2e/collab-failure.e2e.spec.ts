/**
 * Collaborative project course, Prompt 11: failure drills in the browser.
 *  1. The collab service stops in the middle of editing: what both members
 *     typed as it dropped stays on their screens, the editor then pauses
 *     (read-only, "Live editing is paused", as designed), the service comes
 *     back, the clients reconnect by themselves, editing resumes and nothing
 *     typed is lost (a fresh page load, from the server, has every word).
 *  2. The API restarts: the open workspace keeps working (a chat message is
 *     sent, the document reconnects with a new ticket after a reload).
 * Uploads while the virus scanner is down are refused with a friendly message
 * and nothing is stored (collab-chat.integration.spec.ts, "fails closed").
 *
 * The test stops and starts services through shell commands, so it runs the
 * same against the local stack or staging:
 *   E2E_COLLAB_STOP_CMD   e.g. "docker stop gals-staging-collab-1"
 *   E2E_COLLAB_START_CMD  e.g. "docker start gals-staging-collab-1"
 *   E2E_API_RESTART_CMD   optional, e.g. "docker restart gals-staging-api-1"
 *   E2E_SHELL             optional shell for the commands (default: the system shell)
 * plus E2E_BASE_URL and E2E_COLLAB_PASSWORD (demo.collab01, 02).
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const STOP = process.env.E2E_COLLAB_STOP_CMD;
const START = process.env.E2E_COLLAB_START_CMD;
const API_RESTART = process.env.E2E_API_RESTART_CMD;
test.skip(
  !PASSWORD || !STOP || !START,
  'set E2E_COLLAB_PASSWORD, E2E_COLLAB_STOP_CMD and E2E_COLLAB_START_CMD',
);
test.setTimeout(300_000);
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

const run = (cmd: string) =>
  execSync(cmd, { stdio: 'pipe', timeout: 120_000, shell: process.env.E2E_SHELL }).toString();

async function signIn(browser: Browser, login: string): Promise<Page> {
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
  await page.addLocatorHandler(page.locator('[data-testid^="collab-popup-"]'), async (popup) => {
    await popup.getByRole('button', { name: 'Close the question' }).click();
  });
  await page.goto(`${STUDENT_URL}/student.html`);
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(PASSWORD!);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/student/, { timeout: 30_000 });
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

const editor = (p: Page) => p.locator('.ProseMirror');
const status = (p: Page) => p.getByTestId('collab-doc-status');

test('collab service stops mid-edit, then the API restarts: nothing is lost', async ({
  browser,
}) => {
  const a = await signIn(browser, 'demo.collab01');
  const b = await signIn(browser, 'demo.collab02');
  const { courseId, groupId } = await demoGroup(a);
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  const title = `Failure drill ${stamp}`;
  await a.goto(url);
  await a.getByLabel('New document title').fill(title);
  await a.getByRole('button', { name: 'New document' }).click();
  await b.goto(url);
  for (const p of [a, b]) {
    await p.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
    await expect(status(p)).toHaveText('All changes saved', { timeout: 30_000 });
  }
  await editor(a).click();
  await a.keyboard.type(`before-stop-${stamp}`, { delay: 10 });
  await expect(editor(b)).toContainText(`before-stop-${stamp}`, { timeout: 15_000 });

  // 1. The collab service stops. Words typed as it drops are kept on each
  // computer; after a few seconds the editor pauses (read-only, "Live editing
  // is paused", DESIGN.md section 4) instead of letting edits pile up unseen.
  // Put both carets at the end first, so the words go in the moment the
  // service drops (the editor pauses about 8 s after the connection is lost).
  for (const p of [a, b]) {
    await editor(p).click();
    await p.keyboard.press('Control+End');
    await p.keyboard.press('Enter');
  }
  run(STOP!);
  await Promise.all(
    (
      [
        [a, 'a'],
        [b, 'b'],
      ] as const
    ).map(async ([p, who]) => {
      await p.keyboard.type(`${who}-at-drop-${stamp}`, { delay: 2 });
      await expect(editor(p)).toContainText(`${who}-at-drop-${stamp}`);
    }),
  );
  for (const p of [a, b]) {
    await expect(status(p)).toContainText('Live editing is paused', { timeout: 30_000 });
    await expect(editor(p)).toHaveAttribute('contenteditable', 'false');
    await expect(editor(p)).toContainText(`before-stop-${stamp}`);
  }
  await expect(editor(a)).toContainText(`a-at-drop-${stamp}`); // still on A's screen
  await a.waitForTimeout(3000);

  // It comes back: the clients reconnect by themselves and merge.
  run(START!);
  for (const p of [a, b]) {
    await expect(status(p)).toHaveText('All changes saved', { timeout: 90_000 });
    await expect(editor(p)).toHaveAttribute('contenteditable', 'true');
    for (const w of ['before-stop', 'a-at-drop', 'b-at-drop'])
      await expect(editor(p)).toContainText(`${w}-${stamp}`, { timeout: 60_000 });
  }
  // A fresh page load reads the document from the server: every word is there.
  await a.waitForTimeout(2000); // the service writes its batch every 0.5 s
  await b.reload();
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 30_000 });
  for (const w of ['before-stop', 'a-at-drop', 'b-at-drop'])
    await expect(editor(b)).toContainText(`${w}-${stamp}`, { timeout: 30_000 });

  // 2. The API restarts (optional): the workspace keeps working.
  if (API_RESTART) {
    run(API_RESTART);
    await expect
      .poll(() => a.evaluate(async () => (await fetch('/api/health')).status).catch(() => 0), {
        timeout: 120_000,
        intervals: [2000],
      })
      .toBe(200);
    const chat = a.getByTestId('collab-chat');
    await chat.getByLabel('Message your group').fill(`after API restart ${stamp}`);
    await chat.getByRole('button', { name: 'Send' }).click();
    await expect(
      b
        .getByTestId('collab-chat')
        .getByTestId('collab-chat-message')
        .filter({ hasText: `after API restart ${stamp}` }),
    ).toBeVisible({ timeout: 30_000 });
    await a.reload();
    await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 30_000 });
    await expect(status(a)).toHaveText('All changes saved', { timeout: 30_000 });
    await editor(a).click();
    await a.keyboard.press('Control+End');
    await a.keyboard.type(` after-api-${stamp}`, { delay: 10 });
    await expect(editor(b)).toContainText(`after-api-${stamp}`, { timeout: 30_000 });
  }
});
