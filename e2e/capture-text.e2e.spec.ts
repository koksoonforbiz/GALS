/**
 * Keystrokes and clipboard text are recorded in BOTH courses (PI request,
 * 5 December 2026; PI decision 2026-11-25). The app-wide collector
 * (apps/web/src/lib/interaction-log/useInteractionLogger.ts) sends:
 *  - keystroke bursts to /api/logs/keystrokes: every key with its key-down
 *    offset (t) and key-up offset (u, so dwell = u - t), and the field's text;
 *  - copy, cut and paste to /api/logs/clipboard with the text, including
 *    copies made with a copy button (Clipboard API, no copy event) and copies
 *    from the spreadsheet grid (the grid sets the clipboard itself).
 *
 * Part 1, prompting course lesson: typing in an answer box, a keyboard copy
 * and a paste. Part 2, collab workspace: typing in a shared document, the AI
 * assistant's Copy button, and a copy from a spreadsheet cell.
 *
 * Needs the local stack (API with COLLAB_AI_LOCAL_STUB=true) and:
 *   E2E_BASE_URL, E2E_STUDENT_LOGIN, E2E_STUDENT_PASSWORD (prompting course),
 *   E2E_COLLAB_PASSWORD (demo.collab01)
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const LOGIN = process.env.E2E_STUDENT_LOGIN;
const PASSWORD = process.env.E2E_STUDENT_PASSWORD;
const COLLAB_PASSWORD = process.env.E2E_COLLAB_PASSWORD;
test.setTimeout(240_000);
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

type Row = Record<string, unknown> & {
  keys?: Array<{ k: string; t: number; u?: number }>;
  text?: string;
};

async function open(browser: Browser, login: string, password: string) {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'],
    viewport: { width: 1440, height: 900 },
  });
  await ctx.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  await ctx.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      return key.startsWith('gals:eye-calibration-done:') ? '1' : get.call(this, key);
    };
  });
  const page = await ctx.newPage();
  await page.addLocatorHandler(page.locator('[data-testid^="collab-popup-"]'), async (p) => {
    await p.getByRole('button', { name: 'Close the question' }).click();
  });
  const keystrokes: Row[] = [];
  const clipboard: Row[] = [];
  // Counted only once the server has accepted them (2xx).
  page.on('response', (res) => {
    const r = res.request();
    const path = new URL(r.url()).pathname;
    if (r.method() !== 'POST') return;
    if (path !== '/api/logs/keystrokes' && path !== '/api/logs/clipboard') return;
    if (!res.ok()) {
      console.log('REJECTED', path, res.status());
      return;
    }
    const events = (r.postDataJSON() as { events?: Row[] } | null)?.events ?? [];
    if (path === '/api/logs/keystrokes') keystrokes.push(...events);
    else clipboard.push(...events);
  });
  await page.goto(`${BASE}/student.html`);
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(password);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/student/, { timeout: 30_000 });
  return { page, keystrokes, clipboard };
}

/** The collector sends every 30 s and when the tab is hidden: hide it now. */
const flush = (p: Page) =>
  p.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });

const typedWith = (rows: Row[], word: string) =>
  rows.find((r) => typeof r.text === 'string' && r.text.includes(word) && r.keys?.length);

test('prompting course: keystrokes with timings and text; copy and paste with text', async ({
  browser,
}) => {
  test.skip(!LOGIN || !PASSWORD, 'set E2E_STUDENT_LOGIN and E2E_STUDENT_PASSWORD');
  const { page, keystrokes, clipboard } = await open(browser, LOGIN!, PASSWORD!);
  const courseId = await page.evaluate(async () => {
    const res = await fetch('/api/enrollments/my', {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    const rows = (await res.json()) as Array<{ course: { id: string; title: string } }>;
    return rows.find((r) => r.course.title.startsWith('Advanced Prompt Engineering'))?.course.id;
  });
  await page.goto(`${BASE}/student/courses/${courseId}`);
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
  await page.getByLabel('Jump to slide').selectOption('25');
  const reflection = page.getByPlaceholder('Write your reflection…');
  const stamp = Date.now();
  const word = `tokenised${stamp}`;
  await reflection.fill('');
  await reflection.click();
  await page.keyboard.type(`My view changed: ${word}`, { delay: 25 });
  // Keyboard copy of the answer, pasted into the next box.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  const next = page.getByPlaceholder('In my next real task, I will…');
  await next.click();
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(2500); // a burst ends after a 2 s pause
  await flush(page);

  await expect.poll(() => !!typedWith(keystrokes, word), { timeout: 40_000 }).toBe(true);
  const burst = typedWith(keystrokes, word)!;
  expect(burst.keys!.length).toBeGreaterThan(20);
  expect(burst.keys!.some((k) => typeof k.u === 'number' && k.u >= k.t)).toBe(true);
  await expect
    .poll(() => clipboard.filter((c) => String(c.text ?? '').includes(word)).map((c) => c.action), {
      timeout: 40_000,
    })
    .toEqual(expect.arrayContaining(['copy', 'paste']));
});

test('collab workspace: document keystrokes, the AI Copy button, a spreadsheet copy', async ({
  browser,
}) => {
  test.skip(!COLLAB_PASSWORD, 'set E2E_COLLAB_PASSWORD');
  const { page, keystrokes, clipboard } = await open(browser, 'demo.collab01', COLLAB_PASSWORD!);
  const { courseId, groupId } = await page.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('token')}` };
    const rows = (await (await fetch('/api/enrollments/my', { headers: h })).json()) as Array<{
      course: { id: string; title: string };
    }>;
    const courseId = rows.find((r) => r.course.title === 'Collaborative Project (Demo)')!.course.id;
    const home = await (await fetch(`/api/collab/courses/${courseId}/home`, { headers: h })).json();
    return { courseId, groupId: home.group.id as string };
  });
  await page.goto(`${BASE}/student/collab/${courseId}/groups/${groupId}`);
  const stamp = Date.now();

  // Typing in a shared document.
  const doc = `Capture doc ${stamp}`;
  await page.getByLabel('New document title').fill(doc);
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByTestId('collab-doc-tab').filter({ hasText: doc }).click({ timeout: 15_000 });
  await expect(page.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });
  const word = `collaborative${stamp}`;
  await page.locator('.ProseMirror').click();
  await page.keyboard.type(`Our plan: ${word}`, { delay: 25 });
  await page.waitForTimeout(2500);

  // The AI assistant's Copy button (Clipboard API, no copy event).
  await page.getByRole('tab', { name: 'My AI assistant' }).click();
  const ai = page.getByTestId('collab-ai');
  await ai.getByLabel('Ask your AI assistant').fill(`Summarise ${stamp}`);
  await ai.getByRole('button', { name: 'Ask' }).click();
  const reply = ai.getByTestId('collab-ai-assistant').filter({ hasText: `Summarise ${stamp}` });
  await expect(reply).toContainText('local test reply', { timeout: 30_000 });
  await reply.getByRole('button', { name: 'Copy' }).click();

  // A copy from a spreadsheet cell (the grid sets the clipboard itself).
  const sheet = `Capture sheet ${stamp}`;
  await page.getByLabel('New document title').fill(sheet);
  await page.getByLabel('Document type').selectOption('sheet');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByTestId('collab-doc-tab').filter({ hasText: sheet }).click({ timeout: 15_000 });
  await expect(page.getByTestId('collab-sheet-editor')).toHaveAttribute('data-sheet-ready', '1', {
    timeout: 30_000,
  });
  const box = (await page.locator('.fortune-sheet-overlay').first().boundingBox())!;
  const a1 = { x: box.x + 46 + 37, y: box.y + 20 + 10 };
  const cellWord = `cell${stamp}`;
  await page.mouse.dblclick(a1.x, a1.y);
  await page.waitForTimeout(300);
  await page.keyboard.type(cellWord, { delay: 30 });
  await page.keyboard.press('Enter');
  await page.mouse.click(a1.x, a1.y);
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(2500);
  await flush(page);

  await expect.poll(() => !!typedWith(keystrokes, word), { timeout: 40_000 }).toBe(true);
  const burst = typedWith(keystrokes, word)!;
  expect(burst.fieldKind).toBe('contenteditable');
  expect(burst.keys!.some((k) => typeof k.u === 'number')).toBe(true);
  await expect
    .poll(
      () =>
        clipboard.some(
          (c) =>
            c.action === 'copy' &&
            String(c.sourceElement).includes('collab-ai-reply') &&
            String(c.text ?? '').includes(`Summarise ${stamp}`),
        ),
      { timeout: 40_000 },
    )
    .toBe(true);
  await expect
    .poll(
      () => clipboard.some((c) => c.action === 'copy' && String(c.text ?? '').includes(cellWord)),
      { timeout: 40_000 },
    )
    .toBe(true);
});
