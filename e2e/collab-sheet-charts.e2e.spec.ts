/**
 * Collaborative project course: charts and pictures in group spreadsheets
 * (PI request, 6 December 2026).
 *  - a member selects a cell in a filled table and inserts a chart: the
 *    whole filled area is the range, header and labels are guessed, the
 *    preview shows both series; the chart appears in the Charts panel;
 *  - hovering a bar shows its value; the chart can be changed to a line
 *    chart and downloaded as a PNG;
 *  - a teammate who opens the spreadsheet sees the chart, and it follows a
 *    cell edit made by the first member;
 *  - a large picture is made smaller before it is shared: the connection
 *    stays live and the teammate sees the picture;
 *  - the teacher sees the chart read only (no Insert, Edit or Delete);
 *  - deleting the chart removes it for the teammate.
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
    viewport: { width: 1600, height: 900 },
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

async function cellAt(p: Page, r: number, c: number) {
  const overlay = p.locator('.fortune-sheet-overlay').first();
  await overlay.waitFor();
  const box = (await overlay.boundingBox())!;
  return { x: box.x + 46 + 74 * c + 37, y: box.y + 20 + 20 * r + 10 };
}

async function typeCell(p: Page, r: number, c: number, value: string) {
  const { x, y } = await cellAt(p, r, c);
  await p.mouse.click(x, y);
  await p.keyboard.press('Delete');
  await p.mouse.dblclick(x, y);
  await p.waitForTimeout(300);
  await p.keyboard.type(value, { delay: 30 });
  await p.keyboard.press('Enter');
  await p.waitForTimeout(200);
}

test('spreadsheet charts and pictures: insert, hover, edit, PNG, live for teammates, read-only staff', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  const title = `Charts ${stamp}`;
  await a.goto(url);
  await a.getByLabel('New document title').fill(title);
  await a.getByLabel('Document type').selectOption('sheet');
  await a.getByRole('button', { name: 'New document' }).click();
  await a.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
  await ready(a);

  const table = [
    ['Quarter', 'Revenue', 'Costs'],
    ['Q1', '120', '90'],
    ['Q2', '150', '95'],
    ['Q3', '170', '=C3+10'],
  ];
  for (const [r, row] of table.entries())
    for (const [c, v] of row.entries()) await typeCell(a, r, c, v);

  // Insert chart with one cell selected: the filled area is the range.
  const b1 = await cellAt(a, 0, 1);
  await a.mouse.click(b1.x, b1.y);
  await a.getByTestId('collab-sheet-insert-chart').click();
  const dialog = a.getByTestId('collab-sheet-chart-dialog');
  await expect(dialog.getByLabel('Data range')).toHaveValue('A1:C4');
  await expect(dialog.getByLabel('Use the first row as series names')).toBeChecked();
  await expect(dialog.getByLabel('Use the first column as labels')).toBeChecked();
  await expect(dialog.getByTestId('collab-sheet-chart-svg')).toHaveAttribute(
    'data-series',
    'Revenue|Costs',
  );
  // A range without numbers cannot be charted.
  await dialog.getByLabel('Data range').fill('A1:A4');
  await expect(dialog.getByRole('alert')).toHaveText('This range has no numbers to chart.');
  await dialog.getByLabel('Data range').fill('A1:C4');
  await dialog.getByLabel('Title').fill('Revenue and costs');
  await dialog.getByRole('button', { name: 'Insert' }).click();
  await expect(dialog).toHaveCount(0);

  const panel = a.getByTestId('collab-sheet-charts');
  const chart = panel.getByTestId('collab-sheet-chart');
  await expect(chart).toHaveCount(1);
  await expect(chart.getByTestId('collab-sheet-chart-svg')).toHaveAttribute(
    'data-chart-type',
    'column',
  );
  await expect(chart).toContainText('Sheet1!A1:C4');

  // Hover: the bar's value (Q3 costs is a formula result: 105).
  // Costs is the second colour; its last bar is Q3. (A wider invisible hover
  // target sits over each bar, so the pointer is moved without hit checks.)
  await chart.locator('svg path[fill="#f47230"]').last().hover({ force: true });
  await expect(chart.getByTestId('collab-sheet-chart-tip')).toContainText('Q3');
  await expect(chart.getByTestId('collab-sheet-chart-tip')).toContainText('Costs: 105');

  // The data as a table.
  await chart.getByRole('button', { name: 'Table' }).click();
  await expect(chart.getByTestId('collab-sheet-chart-table')).toContainText('105');

  // Change to a line chart.
  await chart.getByRole('button', { name: 'Edit' }).click();
  await dialog.getByText('Line', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(chart.getByTestId('collab-sheet-chart-svg')).toHaveAttribute(
    'data-chart-type',
    'line',
  );

  // PNG download.
  const [png] = await Promise.all([
    a.waitForEvent('download'),
    chart.getByRole('button', { name: 'PNG' }).click(),
  ]);
  expect(png.suggestedFilename()).toBe('Revenue and costs.png');
  const bytes = Buffer.concat(await (await png.createReadStream()).toArray());
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');

  // A teammate opens the spreadsheet: the panel opens with the chart.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(url);
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
  await ready(b);
  const bChart = b.getByTestId('collab-sheet-charts').getByTestId('collab-sheet-chart');
  await expect(bChart).toHaveCount(1, { timeout: 15_000 });
  await expect(bChart.getByTestId('collab-sheet-chart-svg')).toHaveAttribute(
    'data-chart-type',
    'line',
  );
  await bChart.getByRole('button', { name: 'Table' }).click();
  await expect(bChart.getByTestId('collab-sheet-chart-table')).toContainText('120');

  // The chart follows a cell edit made by the first member.
  await typeCell(a, 1, 1, '300');
  await expect(bChart.getByTestId('collab-sheet-chart-table')).toContainText('300', {
    timeout: 15_000,
  });

  // A large picture (about 1 MB as PNG) is made smaller before it is shared.
  const big = await a.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1400;
    c.height = 1000;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(c.width, c.height);
    // A gradient with grain, like a photo: large as PNG, small as JPEG.
    for (let i = 0; i < img.data.length; i += 4) {
      const x = (i / 4) % c.width;
      const y = Math.floor(i / 4 / c.width);
      img.data[i] = (x / c.width) * 200 + Math.random() * 24;
      img.data[i + 1] = (y / c.height) * 200 + Math.random() * 24;
      img.data[i + 2] = 120 + Math.random() * 24;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/png').split(',')[1]!;
  });
  expect(big.length).toBeGreaterThan(300_000);
  // The picture button may be folded into the toolbar's More menu.
  if (!(await a.locator('#fortune-img-upload').count()))
    await a.locator('.fortune-toolbar [data-tips="More"]').click();
  await a.locator('#fortune-img-upload').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(big, 'base64'),
  });
  await expect(b.locator('.luckysheet-modal-dialog-image')).toHaveCount(1, { timeout: 20_000 });
  await expect(a.getByTestId('collab-sheet-status')).toHaveText('All changes saved');
  await expect(a.getByTestId('collab-sheet-notice')).toHaveCount(0);
  const shared = await b
    .locator('.luckysheet-modal-dialog-image')
    .evaluate((el) => el.outerHTML.length);
  expect(shared).toBeLessThan(200_000);

  // The teacher: the chart, read only.
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/collab/${courseId}/groups/${groupId}`);
  await t.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 30_000 });
  await ready(t);
  const tChart = t.getByTestId('collab-sheet-charts').getByTestId('collab-sheet-chart');
  await expect(tChart).toHaveCount(1, { timeout: 15_000 });
  await expect(t.getByTestId('collab-sheet-insert-chart')).toHaveCount(0);
  await expect(tChart.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(tChart.getByRole('button', { name: /Delete/ })).toHaveCount(0);

  // Deleting removes it for the teammate.
  a.once('dialog', (d) => void d.accept());
  await chart.getByRole('button', { name: /Delete chart/ }).click();
  await expect(bChart).toHaveCount(0, { timeout: 15_000 });
  await expect(b.getByTestId('collab-sheet-charts-toggle')).toHaveText('Charts (0)');
});
