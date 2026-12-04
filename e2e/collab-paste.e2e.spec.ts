/**
 * Collaborative project course, Prompt 8: paste sources.
 *  - HTML hint (Wikipedia-style links): chip "Pasted from en.wikipedia.org (likely)", seen by a teammate;
 *  - unknown source: "Add source" only for the person who pasted; the chip updates for everyone;
 *  - a real copy from one GALS document pasted into another: "Pasted from "<title>"";
 *  - the Sources panel lists the websites with who used them; a source added by hand;
 *  - a 5,000-character paste takes under 100 ms of work in the page.
 *
 * Needs the local stack as for collab-chat.e2e.spec.ts.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';

const PASSWORD = process.env.E2E_COLLAB_PASSWORD;
const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
test.skip(!PASSWORD, 'set E2E_COLLAB_PASSWORD');
test.setTimeout(240_000);
// The workspace has lesson sensing since Prompt 9 (webcam with the camera guard).
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

async function signIn(browser: Browser, login: string): Promise<Page> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'],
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

/** A paste as the browser delivers it (text and HTML), at the end of the document. */
async function pasteInto(p: Page, text: string, html?: string) {
  await p.locator('.ProseMirror').click();
  await p.keyboard.press('Control+End');
  await p.keyboard.press('Enter');
  return p.locator('.ProseMirror').evaluate(
    (el, { text, html }) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      if (html) dt.setData('text/html', html);
      const t0 = performance.now();
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
      return performance.now() - t0;
    },
    { text, html },
  );
}

const chip = (p: Page, text: string) =>
  p.locator('.ProseMirror').getByTestId('collab-paste-chip').filter({ hasText: text });

async function newDoc(p: Page, title: string) {
  await p.getByLabel('New document title').fill(title);
  await p.getByRole('button', { name: 'New document' }).click();
  await p.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(p.getByTestId('collab-doc-status')).toHaveText('All changes saved', {
    timeout: 30_000,
  });
}

test('paste sources: chips, add source, internal copy, Sources panel and timing', async ({
  browser,
}) => {
  const a = await signIn(browser, 'demo.collab01');
  const { courseId, groupId } = await demoGroup(a);
  const workspace = `${STUDENT_URL}/student/collab/${courseId}/groups/${groupId}`;
  const stamp = Date.now();
  await a.goto(workspace);
  const title = `Paste test ${stamp}`;
  await newDoc(a, title);

  // 1. Wikipedia-style HTML: a likely domain.
  const wikiText = `Singapore is an island country and city-state in Southeast Asia ${stamp}.`;
  const wikiHtml = `<meta charset='utf-8'><span>Singapore is an <a href="https://en.wikipedia.org/wiki/Island_country">island country</a> and <a href="https://en.wikipedia.org/wiki/City-state">city-state</a> in Southeast Asia ${stamp}.</span>`;
  await pasteInto(a, wikiText, wikiHtml);
  await expect(chip(a, 'Pasted from en.wikipedia.org (likely)')).toBeVisible({ timeout: 15_000 });

  // The teammate sees the same chip.
  const b = await signIn(browser, 'demo.collab02');
  await b.goto(workspace);
  await b.getByTestId('collab-doc-tab').filter({ hasText: title }).click();
  await expect(chip(b, 'Pasted from en.wikipedia.org (likely)')).toBeVisible({ timeout: 30_000 });

  // 2. Unknown source, then "Add source" (only for the person who pasted it).
  await pasteInto(a, `A sentence from somewhere without any clue ${stamp}.`);
  const unknownA = chip(a, 'Source unknown');
  await expect(unknownA.getByRole('button', { name: 'Add source' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(chip(b, 'Source unknown')).toBeVisible({ timeout: 15_000 });
  await expect(chip(b, 'Source unknown').getByRole('button', { name: 'Add source' })).toHaveCount(
    0,
  );
  await unknownA.getByRole('button', { name: 'Add source' }).click();
  const dialog = a.getByRole('dialog', { name: 'Add a source' });
  await dialog.getByLabel('Web address').fill('https://www.mas.gov.sg/statistics');
  await dialog.getByRole('button', { name: 'Add source' }).click();
  await expect(chip(a, 'Pasted from mas.gov.sg')).toBeVisible({ timeout: 15_000 });
  await expect(chip(b, 'Pasted from mas.gov.sg')).toBeVisible({ timeout: 15_000 });
  await expect(chip(b, 'Pasted from mas.gov.sg').locator('a')).toHaveAttribute(
    'href',
    'https://www.mas.gov.sg/statistics',
  );

  // 3. A real copy from this document, pasted into another document of the group.
  const docText =
    (await a
      .locator('.ProseMirror p')
      .filter({ hasText: `island country and city-state in Southeast Asia ${stamp}` })
      .first()
      .textContent()) ?? '';
  await a
    .locator('.ProseMirror p')
    .filter({ hasText: `island country and city-state in Southeast Asia ${stamp}` })
    .first()
    .click({ clickCount: 3 });
  await a.keyboard.press('Control+C');
  const title2 = `Paste target ${stamp}`;
  await newDoc(a, title2);
  await a.locator('.ProseMirror').click();
  const recorded = a.waitForResponse(
    (r) => r.url().includes('/pastes') && r.request().method() === 'POST',
  );
  await a.keyboard.press('Control+V');
  const body = await (await recorded).json();
  expect(body.paste).toMatchObject({ method: 'internal', sourceTitle: title });
  await expect(chip(a, `Pasted from "${title}"`)).toBeVisible({ timeout: 15_000 });
  expect(docText.length).toBeGreaterThan(20);

  // 4. Sources panel: websites with who used them; a source added by hand.
  const panel = a.getByTestId('collab-sources');
  await expect(panel).toContainText('en.wikipedia.org');
  await expect(panel).toContainText('mas.gov.sg');
  await expect(
    panel.getByTestId('collab-source-group').filter({ hasText: 'en.wikipedia.org' }),
  ).toContainText('Demo Student 01');
  await panel.getByRole('button', { name: 'Add a source' }).click();
  await panel.getByLabel('Kind of source').selectOption('textbook');
  await panel.getByLabel('Source title').fill(`Corporate Finance ${stamp}`);
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel).toContainText(`Corporate Finance ${stamp}`);
  await expect(b.getByTestId('collab-sources')).toContainText(`Corporate Finance ${stamp}`, {
    timeout: 15_000,
  });

  // 5. Timing: a 5,000-character paste (text and HTML) is handled in under 100 ms in the page.
  const para =
    'Revenue rose while operating expenses grew faster, so net income fell in the year. ';
  const big = para.repeat(Math.ceil(5000 / para.length)).slice(0, 5000);
  const ms = await pasteInto(a, big, `<p>${big}</p>`);
  expect(ms).toBeLessThan(100);
  await expect(chip(a, 'Source unknown').last()).toBeVisible({ timeout: 15_000 });
});
