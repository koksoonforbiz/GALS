/**
 * Collaborative project course: charts in group spreadsheets, as in Excel
 * (PI request, 6 and 7 December 2026).
 *
 * On the sheet:
 *  - Insert Chart with one cell selected takes the whole table; the gallery
 *    opens on the recommended chart; the chart sits on the sheet with its
 *    data range outlined; it can be moved and resized;
 *  - Add Chart Element (data labels, legend), title editing, Change Chart
 *    Type, Switch Row/Column, data table, picture download;
 *  - a teammate sees the chart and it follows a cell edit; a large picture
 *    is made smaller before it is shared; the teacher sees the chart read
 *    only; Delete removes it for the teammate and Undo brings it back.
 *
 * Into a document (Excel's linked chart in Word):
 *  - "Copy chart", then Ctrl+V in a group document pastes a linked chart;
 *  - a teammate with the document open sees it redraw when the table
 *    changes, a formula result included;
 *  - Update now and Unlink: the unlinked chart keeps the updated values and
 *    no longer follows the table; Open spreadsheet selects the chart in its
 *    sheet; the Word download carries the chart as a picture.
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
    permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'],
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
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message, e.stack?.slice(0, 1200)));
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

async function newDoc(p: Page, url: string, title: string, kind: 'sheet' | 'report') {
  await p.goto(url);
  await p.getByLabel('New document title').fill(title);
  await p.getByLabel('Document type').selectOption(kind);
  await p.getByRole('button', { name: 'New document' }).click();
  await p.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
}

async function openDoc(p: Page, title: string) {
  await p.getByTestId('collab-doc-tab').filter({ hasText: title }).click({ timeout: 15_000 });
}

const TABLE = [
  ['Quarter', 'Revenue', 'Costs'],
  ['Q1', '120', '90'],
  ['Q2', '150', '95'],
  ['Q3', '170', '=C3+10'],
];

async function fillTable(p: Page) {
  for (const [r, row] of TABLE.entries())
    for (const [c, v] of row.entries()) await typeCell(p, r, c, v);
}

const posOf = async (chart: ReturnType<Page['locator']>) =>
  ((await chart.getAttribute('data-pos')) ?? '').split(',').map(Number);

test('charts on the sheet work like Excel: gallery, move, resize, elements, type, live, read-only staff, undo', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const title = `Charts ${Date.now()}`;
  await newDoc(a, url, title, 'sheet');
  await ready(a);
  await fillTable(a);

  // Insert Chart with one cell selected: the gallery, on the recommended chart.
  const b2 = await cellAt(a, 1, 1);
  await a.mouse.click(b2.x, b2.y);
  await a.getByTestId('collab-sheet-insert-chart').click();
  const gallery = a.getByTestId('collab-sheet-chart-gallery');
  await expect(gallery).toBeVisible();
  await expect(gallery.getByRole('heading', { name: 'Insert Chart' })).toBeVisible();
  await expect(gallery.getByTestId('collab-sheet-gallery-name')).toContainText('Clustered Column');
  await expect(gallery.getByTestId('collab-sheet-chart-svg').last()).toHaveAttribute(
    'data-series',
    'Revenue|Costs',
  );
  await gallery.locator('[data-gallery="column-stacked"]').click();
  await expect(gallery.getByTestId('collab-sheet-gallery-name')).toContainText('Stacked Column');
  await a.getByTestId('collab-sheet-gallery-ok').click();
  await expect(gallery).toHaveCount(0);

  // On the sheet, selected, its data range outlined; the Chart Design bar shows.
  const chart = a.getByTestId('collab-sheet-chart');
  await expect(chart).toHaveCount(1);
  await expect(chart).toHaveAttribute('data-selected', '1');
  const svg = chart.getByTestId('collab-sheet-chart-svg');
  await expect(svg).toHaveAttribute('data-chart-type', 'column');
  await expect(svg).toHaveAttribute('data-variant', 'stacked');
  for (const part of ['names', 'labels', 'values'])
    await expect(a.getByTestId(`collab-sheet-chart-range-${part}`)).toBeVisible();
  const design = a.getByTestId('collab-sheet-chart-design');
  await expect(design).toBeVisible();

  // Hover: Q3 costs is a formula result (105).
  await chart.locator('svg path[fill="#f47230"]').last().hover({ force: true });
  await expect(chart.getByTestId('collab-sheet-chart-tip')).toContainText('Costs: 105');

  // Move, then resize from the bottom-right handle.
  const [x0, y0, w0, h0] = await posOf(chart);
  const box = (await chart.boundingBox())!;
  await a.mouse.move(box.x + 60, box.y + box.height - 20);
  await a.mouse.down();
  await a.mouse.move(box.x + 110, box.y + box.height + 10, { steps: 6 });
  await a.mouse.up();
  await expect.poll(async () => (await posOf(chart))[0]! - x0!).toBeGreaterThan(40);
  const [, y1] = await posOf(chart);
  expect(y1! - y0!).toBeGreaterThan(20);
  const se = chart.locator('[data-handle="se"]');
  const hb = (await se.boundingBox())!;
  await a.mouse.move(hb.x + 4, hb.y + 4);
  await a.mouse.down();
  await a.mouse.move(hb.x + 84, hb.y + 44, { steps: 6 });
  await a.mouse.up();
  await expect.poll(async () => (await posOf(chart))[2]! - w0!).toBeGreaterThan(60);
  expect((await posOf(chart))[3]! - h0!).toBeGreaterThan(30);

  // Add Chart Element: data labels on, legend on the right.
  await a.getByTestId('collab-sheet-chart-add-element').click();
  const elements = a.getByTestId('collab-sheet-chart-elements');
  await elements.getByLabel('Data Labels').check();
  await elements.getByText('Right', { exact: true }).click();
  await expect(svg).toHaveAttribute('data-labels', '1');
  await expect(svg).toHaveAttribute('data-legend', 'right');
  await a.keyboard.press('Escape');

  // Double-click the title to edit it.
  await svg.locator('[data-part="title"]').dblclick({ force: true });
  await chart.getByRole('textbox', { name: 'Chart title' }).fill('Revenue and costs');
  await chart.getByRole('textbox', { name: 'Chart title' }).press('Enter');
  await expect(svg).toContainText('Revenue and costs');

  // Change Chart Type, Switch Row/Column.
  await design.getByRole('button', { name: 'Change Chart Type' }).click();
  await expect(gallery.getByRole('heading', { name: 'Change Chart Type' })).toBeVisible();
  await gallery.locator('[data-gallery="line-markers"]').click();
  await a.getByTestId('collab-sheet-gallery-ok').click();
  await expect(svg).toHaveAttribute('data-chart-type', 'line');
  await design.getByRole('button', { name: 'Switch Row/Column' }).click();
  await expect(svg).toHaveAttribute('data-series', 'Q1|Q2|Q3');
  await design.getByRole('button', { name: 'Switch Row/Column' }).click();
  await expect(svg).toHaveAttribute('data-series', 'Revenue|Costs');

  // The data as a table; the picture.
  await design.getByRole('button', { name: 'Data table' }).click();
  await expect(a.getByTestId('collab-sheet-chart-table')).toContainText('105');
  const [png] = await Promise.all([
    a.waitForEvent('download'),
    design.getByRole('button', { name: 'Download picture' }).click(),
  ]);
  expect(png.suggestedFilename()).toBe('Revenue and costs.png');
  const bytes = Buffer.concat(await (await png.createReadStream()).toArray());
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');

  // A teammate sees the chart on the sheet; it follows a cell edit.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(url);
  await openDoc(b, title);
  await ready(b);
  const bChart = b.getByTestId('collab-sheet-chart');
  await expect(bChart).toHaveCount(1, { timeout: 15_000 });
  await expect(bChart.getByTestId('collab-sheet-chart-svg')).toHaveAttribute(
    'data-chart-type',
    'line',
  );
  await bChart.click({ position: { x: 30, y: 30 } });
  await b
    .getByTestId('collab-sheet-chart-design')
    .getByRole('button', { name: 'Data table' })
    .click();
  await expect(b.getByTestId('collab-sheet-chart-table')).toContainText('120');
  await typeCell(a, 1, 1, '300');
  await expect(b.getByTestId('collab-sheet-chart-table')).toContainText('300', {
    timeout: 15_000,
  });

  // A large picture (about 1 MB as PNG) is made smaller before it is shared.
  const big = await a.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 1400;
    c.height = 1000;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(c.width, c.height);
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
  if (!(await a.locator('#fortune-img-upload').count()))
    await a.locator('.fortune-toolbar [data-tips="More"]').click();
  await a.locator('#fortune-img-upload').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(big, 'base64'),
  });
  await expect(b.locator('.luckysheet-modal-dialog-image')).toHaveCount(1, { timeout: 20_000 });
  await expect(a.getByTestId('collab-sheet-status')).toHaveText('All changes saved');
  const shared = await b
    .locator('.luckysheet-modal-dialog-image')
    .evaluate((el) => el.outerHTML.length);
  expect(shared).toBeLessThan(200_000);

  // The teacher: the chart, read only (Copy and the data table, no editing).
  const t = await signIn(browser, STAFF_URL, '/login', 'demo.collab.teacher');
  await t.goto(`${STAFF_URL}/teacher/collab/${courseId}/groups/${groupId}`);
  await openDoc(t, title);
  await ready(t);
  const tChart = t.getByTestId('collab-sheet-chart');
  await expect(tChart).toHaveCount(1, { timeout: 15_000 });
  await expect(t.getByTestId('collab-sheet-insert-chart')).toHaveCount(0);
  await tChart.click({ position: { x: 30, y: 30 } });
  const tDesign = t.getByTestId('collab-sheet-chart-design');
  await expect(tDesign.getByTestId('collab-sheet-chart-copy')).toBeVisible();
  await expect(tDesign.getByRole('button', { name: 'Change Chart Type' })).toHaveCount(0);
  await expect(tDesign.getByRole('button', { name: /Delete chart/ })).toHaveCount(0);
  await expect(tChart.locator('[data-handle]')).toHaveCount(0);

  // Delete (the key, as in Excel) removes it for the teammate; Undo brings it back.
  await chart.click({ position: { x: 30, y: 30 } });
  await a.keyboard.press('Delete');
  await expect(bChart).toHaveCount(0, { timeout: 15_000 });
  await a.getByTestId('collab-sheet-chart-undo').click();
  await expect(bChart).toHaveCount(1, { timeout: 15_000 });
  await expect(b.getByTestId('collab-sheet-charts-toggle')).toContainText('Charts (1)');
});

test('a copied chart pastes into a document linked to its table: live redraw, update, unlink, open, Word download', async ({
  browser,
}) => {
  const a = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const url = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  const sheetTitle = `Linked data ${stamp}`;
  const docTitle = `Linked report ${stamp}`;
  await newDoc(a, url, sheetTitle, 'sheet');
  await ready(a);
  await fillTable(a);
  const b2 = await cellAt(a, 1, 1);
  await a.mouse.click(b2.x, b2.y);
  await a.getByTestId('collab-sheet-insert-chart').click();
  await a.getByTestId('collab-sheet-gallery-ok').click();
  await expect(a.getByTestId('collab-sheet-chart')).toHaveCount(1);

  // Copy chart, then paste into a document.
  await a.getByTestId('collab-sheet-chart-copy').click();
  await expect(a.getByTestId('collab-sheet-notice')).toContainText('Chart copied');
  await newDoc(a, url, docTitle, 'report');
  const editor = a.locator('.ProseMirror').first();
  await editor.click();
  await a.keyboard.type('Our revenue by quarter:');
  await a.keyboard.press('Enter');
  await a.keyboard.press('ControlOrMeta+V');
  const docChart = a.getByTestId('collab-doc-chart');
  await expect(docChart).toHaveCount(1, { timeout: 10_000 });
  const body = docChart.getByTestId('collab-doc-chart-body');
  await expect(body).toHaveAttribute('data-source', 'live', { timeout: 20_000 });
  await expect(body).toHaveAttribute('data-values', '120,150,170|90,95,105');
  await expect(docChart.getByTestId('collab-doc-chart-caption')).toContainText(
    `Linked to ${sheetTitle}`,
  );

  // A teammate with the document open: the chart redraws when the table
  // changes, the formula result (Costs Q3 = C3 + 10) included.
  const b = await signIn(browser, STUDENT_URL, '/student.html', 'demo.collab02');
  await b.goto(url);
  await openDoc(b, docTitle);
  const bBody = b.getByTestId('collab-doc-chart').getByTestId('collab-doc-chart-body');
  await expect(bBody).toHaveAttribute('data-values', '120,150,170|90,95,105', {
    timeout: 20_000,
  });
  await openDoc(a, sheetTitle);
  await ready(a);
  await typeCell(a, 1, 1, '300');
  await typeCell(a, 2, 2, '195');
  await expect(bBody).toHaveAttribute('data-values', '300,150,170|90,195,205', {
    timeout: 20_000,
  });

  // Update now, then Unlink: the chart keeps the updated values and stops following.
  await b.getByTestId('collab-doc-chart').click({ position: { x: 40, y: 80 } });
  await b.getByTestId('collab-doc-chart-refresh').click();
  await expect(b.getByTestId('collab-doc-chart-caption')).toContainText('Chart updated');
  await b.getByTestId('collab-doc-chart-unlink').click();
  await expect(bBody).toHaveAttribute('data-live-status', 'unlinked');
  await expect(bBody).toHaveAttribute('data-source', 'saved');
  await expect(bBody).toHaveAttribute('data-values', '300,150,170|90,195,205');
  await typeCell(a, 1, 1, '400');
  await b.waitForTimeout(2000);
  await expect(bBody).toHaveAttribute('data-values', '300,150,170|90,195,205');
  await expect(b.getByTestId('collab-doc-chart-caption')).toContainText('Not linked');

  // Paste a second, linked copy; Open spreadsheet selects the chart in its sheet.
  await a.getByTestId('collab-sheet-chart').click({ position: { x: 30, y: 30 } });
  // The sheet's own chart has the new value before it is copied.
  await a
    .getByTestId('collab-sheet-chart-design')
    .getByRole('button', { name: 'Data table' })
    .click();
  await expect(a.getByTestId('collab-sheet-chart-table')).toContainText('400');
  await a.getByTestId('collab-sheet-chart-copy').click();
  await openDoc(a, docTitle);
  await a.locator('.ProseMirror').first().getByText('Our revenue by quarter:').click();
  await a.keyboard.press('End');
  await a.keyboard.press('ControlOrMeta+V');
  await expect(a.getByTestId('collab-doc-chart')).toHaveCount(2, { timeout: 10_000 });
  const linked = a.locator('[data-testid="collab-doc-chart"][data-linked="1"]');
  await expect(linked).toHaveCount(1, { timeout: 10_000 });
  await expect(linked.getByTestId('collab-doc-chart-body')).toHaveAttribute(
    'data-values',
    '400,150,170|90,195,205',
    { timeout: 20_000 },
  );

  // The Word download carries the charts as pictures.
  const [doc] = await Promise.all([
    a.waitForEvent('download'),
    a.getByRole('button', { name: 'Download as Word (.doc)' }).click(),
  ]);
  const html = Buffer.concat(await (await doc.createReadStream()).toArray()).toString('utf8');
  expect((html.match(/<img src="data:image\/png/g) ?? []).length).toBe(2);
  expect(html).not.toContain('collab-doc-chart-tools');

  await linked.click({ position: { x: 40, y: 80 } });
  await a.getByTestId('collab-doc-chart-open').click();
  await ready(a);
  await expect(a.getByTestId('collab-sheet-chart')).toHaveAttribute('data-selected', '1', {
    timeout: 10_000,
  });
  await expect(a.getByTestId('collab-sheet-chart-design')).toBeVisible();
});
