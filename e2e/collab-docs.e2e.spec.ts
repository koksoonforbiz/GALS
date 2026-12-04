/**
 * Collaborative project course: the Google Docs style editor (PI request,
 * 4 December 2026).
 *  - formatting from the toolbar (heading, bold, font, size, colour,
 *    alignment, checklist, table, link, page break) reaches a teammate live;
 *  - pages: a long document is shown on several A4-shaped pages with page
 *    numbers; typing stays responsive (pages are measured when typing pauses);
 *  - find and replace (counts, replace all), word count;
 *  - download as a Word file; the print button opens the print dialog;
 *  - the read-only teacher view keeps find, print and download only.
 * Submissions keep the formatting: doc-export.spec.ts (server-side HTML).
 *
 * Needs the local stack and demo seed: E2E_BASE_URL, E2E_STAFF_URL,
 * E2E_COLLAB_PASSWORD (demo.collab01, 02, teacher).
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

async function signIn(browser: Browser, base: string, entry: string, login: string): Promise<Page> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone'],
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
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
    return { courseId, groupId: home.group.id as string };
  });
}

const editor = (p: Page) => p.locator('.ProseMirror');
const tb = (p: Page, name: string) =>
  p.getByTestId('collab-doc-toolbar').getByRole('button', { name, exact: true });

test('Google Docs style editing: toolbar, pages, find and replace, download, read-only view', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  const title = `Docs editor ${stamp}`;
  await a.goto(url);
  await a.getByLabel('New document title').fill(title);
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
  await expect(a.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });

  // Toolbar formatting.
  await editor(a).click();
  await a.getByLabel('Text style').selectOption('h1');
  await a.keyboard.type(`Report ${stamp}`);
  await a.keyboard.press('Enter');
  await a.keyboard.type('Plain then ');
  await tb(a, 'Bold').click();
  await a.keyboard.type('bold words');
  await tb(a, 'Bold').click();
  await a.keyboard.press('Enter');
  await a.getByLabel('Font', { exact: true }).selectOption({ label: 'Georgia' });
  await a.getByLabel('Font size').selectOption('18px');
  await a.keyboard.type('Georgia eighteen');
  await a.getByLabel('Font', { exact: true }).selectOption({ label: 'Default' });
  await a.getByLabel('Font size').selectOption('');
  await a.keyboard.press('Enter');
  await tb(a, 'Align centre').click();
  await a.keyboard.type('Centred');
  await a.keyboard.press('Enter');
  await tb(a, 'Align left').click();
  await tb(a, 'Checklist').click();
  await a.keyboard.type('First task');
  await a.keyboard.press('Enter');
  await a.keyboard.press('Enter');
  await a.getByTestId('collab-tb-table').click();
  await a.getByRole('menuitem', { name: 'Insert table (3 x 3)' }).click();
  await a.keyboard.type('Region');
  await a.keyboard.press('Tab');
  await a.keyboard.type('Revenue');

  const ed = editor(a);
  await expect(ed.locator('h1')).toHaveText(`Report ${stamp}`);
  await expect(ed.locator('strong')).toHaveText('bold words');
  await expect(ed.locator('span[style*="Georgia"]')).toHaveText('Georgia eighteen');
  await expect(ed.locator('span[style*="font-size: 18px"]')).toHaveText('Georgia eighteen');
  await expect(ed.locator('p[style*="text-align: center"]')).toHaveText('Centred');
  await expect(ed.locator('ul[data-type="taskList"] li')).toContainText('First task');
  await expect(ed.locator('table th').first()).toHaveText('Region');

  // A teammate sees the same formatting, live.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(url);
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
  await expect(editor(b).locator('h1')).toHaveText(`Report ${stamp}`, { timeout: 30_000 });
  await expect(editor(b).locator('strong')).toHaveText('bold words');
  await expect(editor(b).locator('table th').first()).toHaveText('Region');
  await expect(editor(b).locator('span[style*="Georgia"]')).toHaveText('Georgia eighteen');

  // Pages: a long document spreads over several pages, with page numbers.
  // Below the table: the empty paragraph the editor keeps at the end.
  await ed.locator(':scope > p').last().click();
  for (let i = 1; i <= 45; i++) {
    await a.keyboard.press('Enter');
    await a.keyboard.insertText(`Line ${i} about the figures ${stamp}.`);
  }
  await expect(a.locator('.collab-page-gap').first()).toBeVisible({ timeout: 10_000 });
  expect(await a.locator('.collab-page-gap').count()).toBeGreaterThanOrEqual(1);
  await expect(a.locator('.collab-page-number').first()).toContainText(/^1 of \d+$/);
  // Typing stays responsive with several pages (measured when typing pauses).
  const t0 = Date.now();
  await a.keyboard.press('Enter');
  await a.keyboard.type('Quick typing check.');
  expect(Date.now() - t0).toBeLessThan(8_000);
  await expect(a.getByTestId('collab-word-count')).toContainText(/\d+ words/);

  // A manual page break starts a new page.
  const gapsBefore = await a.locator('.collab-page-gap').count();
  await a.keyboard.press('Control+Enter');
  await a.keyboard.type(`After the break ${stamp}`);
  await expect
    .poll(() => a.locator('.collab-page-gap').count(), { timeout: 10_000 })
    .toBeGreaterThan(gapsBefore);
  await expect(ed.locator('.collab-page-break')).toHaveCount(1);

  // Find and replace.
  await a.getByTestId('collab-tb-find').click();
  const bar = a.getByTestId('collab-find-bar');
  await bar.getByLabel('Find in document').fill('figures');
  await expect(a.getByTestId('collab-find-count')).toHaveText('1 of 45');
  await bar.getByLabel('Replace with').fill('numbers');
  await bar.getByRole('button', { name: 'Replace all' }).click();
  await expect(a.getByTestId('collab-find-count')).toHaveText('0 of 0');
  await expect(editor(b)).toContainText(`Line 45 about the numbers ${stamp}.`, { timeout: 20_000 });
  await bar.getByRole('button', { name: 'Close' }).click();

  // Download as a Word file.
  const [download] = await Promise.all([
    a.waitForEvent('download'),
    tb(a, 'Download as Word (.doc)').click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${title}.doc`);
  const docHtml = await (await download.createReadStream())
    .toArray()
    .then((parts) => Buffer.concat(parts).toString('utf8'));
  expect(docHtml).toContain(`Report ${stamp}`);
  expect(docHtml).toContain('<table');
  expect(docHtml).not.toContain('collab-page-gap');

  // Print builds a hidden print frame and opens the browser's print dialog.
  const printed = a.waitForEvent('frameattached');
  await tb(a, 'Print or save as PDF').click();
  await printed;

  // The teacher's read-only view: find, print and download only.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/collab/${courseId}/groups/${groupId}`);
  await t.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 30_000 });
  await expect(editor(t).locator('h1')).toHaveText(`Report ${stamp}`, { timeout: 30_000 });
  await expect(tb(t, 'Bold')).toBeDisabled();
  await expect(tb(t, 'Table')).toBeDisabled();
  await expect(tb(t, 'Find and replace')).toBeEnabled();
  await expect(tb(t, 'Download as Word (.doc)')).toBeEnabled();
});
