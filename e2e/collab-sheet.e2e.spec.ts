/**
 * Collaborative project course: group spreadsheets (Google Sheets style; PI
 * request, 4 December 2026).
 *  - a member creates a spreadsheet, types values and a formula; the CSV
 *    download shows the computed result;
 *  - a teammate who opens it later sees the same sheet (replayed from the
 *    shared change list), and sees new edits live;
 *  - both type into different cells at the same time and end with the same
 *    sheet;
 *  - a dataset opens as a group spreadsheet (header row, numbers);
 *  - the teacher's read-only view has no toolbar and cannot edit, but can
 *    download;
 *  - spreadsheets are not offered for milestone submissions.
 * The grid is a canvas, so cells are reached by position and checked through
 * "Download sheet as CSV".
 *
 * Needs the local stack and demo seed: E2E_BASE_URL, E2E_STAFF_URL,
 * E2E_COLLAB_PASSWORD (demo.collab01, 02, teacher).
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

const ready = (p: Page) =>
  expect(p.getByTestId('collab-sheet-editor')).toHaveAttribute('data-sheet-ready', '1', {
    timeout: 30_000,
  });

/** Centre of a cell on the grid canvas (row header 46 px, column header 20 px, cells 74 x 20). */
async function cellAt(p: Page, r: number, c: number) {
  const overlay = p.locator('.fortune-sheet-overlay').first();
  await overlay.waitFor();
  const box = (await overlay.boundingBox())!;
  return { x: box.x + 46 + 74 * c + 37, y: box.y + 20 + 20 * r + 10 };
}

async function typeCell(p: Page, r: number, c: number, value: string) {
  const { x, y } = await cellAt(p, r, c);
  // Clear the cell first (a double click edits at the end of the existing value).
  await p.mouse.click(x, y);
  await p.keyboard.press('Delete');
  await p.mouse.dblclick(x, y);
  await p.waitForTimeout(300); // the cell editor opens on the double click
  await p.keyboard.type(value, { delay: 30 });
  await p.keyboard.press('Enter');
  await p.waitForTimeout(200);
}

async function csv(p: Page): Promise<string> {
  const [download] = await Promise.all([
    p.waitForEvent('download'),
    p.getByTestId('collab-sheet-csv').click(),
  ]);
  const parts = await (await download.createReadStream()).toArray();
  return Buffer.concat(parts)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
}

test('group spreadsheets: formulas, live sync, concurrent edits, dataset import, read-only staff', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  const title = `Budget ${stamp}`;
  await a.goto(url);
  await a.getByLabel('New document title').fill(title);
  await a.getByLabel('Document type').selectOption('sheet');
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
  await ready(a);
  await expect(a.getByTestId('collab-sheet-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });

  // Values and a formula.
  await typeCell(a, 0, 0, 'Revenue');
  await typeCell(a, 1, 0, '120');
  await typeCell(a, 2, 0, '80');
  await typeCell(a, 3, 0, '=SUM(A2:A3)');
  await expect.poll(() => csv(a), { timeout: 15_000 }).toBe('Revenue\r\n120\r\n80\r\n200');

  // A teammate opens it later: the same sheet.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(url);
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
  await ready(b);
  await expect.poll(() => csv(b), { timeout: 15_000 }).toBe('Revenue\r\n120\r\n80\r\n200');

  // Live: a new edit reaches the open teammate, formulas recalculate there.
  await typeCell(a, 1, 0, '150');
  await expect.poll(() => csv(b), { timeout: 15_000 }).toBe('Revenue\r\n150\r\n80\r\n230');

  // Both type at the same moment into different cells: the same sheet for both.
  await Promise.all([typeCell(a, 0, 1, 'Costs'), typeCell(b, 0, 2, 'Profit')]);
  await Promise.all([typeCell(a, 1, 1, '90'), typeCell(b, 1, 2, '=A2-B2')]);
  const expected = 'Revenue,Costs,Profit\r\n150,90,60\r\n80\r\n230';
  await expect.poll(() => csv(a), { timeout: 20_000 }).toBe(expected);
  await expect.poll(() => csv(b), { timeout: 20_000 }).toBe(expected);

  // Spreadsheets are not offered for milestone submissions.
  const milestone = a.getByTestId('collab-milestones').locator('li').first();
  await milestone.getByRole('button', { name: /Submit (a document|again)/ }).click();
  await expect(
    milestone.getByLabel('Document to submit').locator('option', { hasText: title }),
  ).toHaveCount(0);

  // A dataset opens as a group spreadsheet.
  await a
    .getByTestId('collab-left-panel')
    .getByRole('button', { name: /Quarterly figures 2023 to 2026/ })
    .first()
    .click();
  const before = await a.getByTestId('collab-sheet-editor').getAttribute('data-document-id');
  await a.getByTestId('collab-open-as-sheet').click();
  await expect(a.getByTestId('collab-sheet-editor')).not.toHaveAttribute(
    'data-document-id',
    before!,
    { timeout: 30_000 },
  );
  await ready(a);
  const data = await csv(a);
  expect(data.split('\r\n')[0]).toMatch(/^quarter,revenue_sgd,/);
  expect(data.split('\r\n').length).toBeGreaterThan(10);

  // The teacher: read only (no toolbar, no editing), download allowed.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/collab/${courseId}/groups/${groupId}`);
  await t.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 30_000 });
  await ready(t);
  await expect(t.getByTestId('collab-sheet-editor')).toContainText('Read only');
  await expect(t.locator('.fortune-toolbar')).toHaveCount(0);
  await typeCell(t, 5, 0, 'staff edit');
  await expect.poll(() => csv(t), { timeout: 15_000 }).toBe(expected);
});
