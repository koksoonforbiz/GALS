/**
 * Content-Security-Policy check (pen-test hardening, 15 December 2026).
 *
 * Serves the production build with the exact policy from
 * deploy/nginx/snippets/security-headers.conf added to every page, opens the
 * main student and staff pages (lessons with eye tracking, the collab
 * workspace, session replay, the in-browser Python runtime) and fails on any
 * CSP violation the browser reports.
 *
 * Run against `vite preview` of dist-student and dist-admin (the dev server
 * injects inline scripts, so it cannot be used):
 *   E2E_BASE_URL=http://localhost:5191 E2E_STAFF_URL=http://localhost:5192 \
 *   E2E_COLLAB_PASSWORD=... CSP_STUDENT_PATHS=/student/courses/<id>,... \
 *   CSP_STAFF_PATHS=/teacher/courses/<id>,... npx playwright test e2e/csp.e2e.spec.ts
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const STUDENT_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5191';
const STAFF_URL = process.env.E2E_STAFF_URL ?? 'http://localhost:5192';
const PASSWORD = process.env.E2E_COLLAB_PASSWORD ?? '';
const STUDENT_LOGIN = process.env.CSP_STUDENT_LOGIN ?? 'demo.collab01';
const STAFF_LOGIN = process.env.CSP_STAFF_LOGIN ?? 'demo.collab.teacher';
const list = (v: string | undefined) => (v ?? '').split(',').filter(Boolean);

const STUDENT_PATHS = [
  '/student',
  '/student/courses',
  '/student/catalog',
  '/student/chat-history',
  '/student/review-queue',
  '/account/security',
  ...list(process.env.CSP_STUDENT_PATHS),
];
const STAFF_PATHS = [
  '/teacher',
  '/teacher/courses',
  '/teacher/ai-settings',
  '/teacher/user-management',
  '/teacher/questions',
  '/teacher/assessments',
  '/teacher/announcements',
  ...list(process.env.CSP_STAFF_PATHS),
];

/** The policy exactly as nginx sends it, with $host filled in for this origin. */
function policyFor(origin: string): string {
  const conf = readFileSync(
    path.join(__dirname, '..', 'deploy', 'nginx', 'snippets', 'security-headers.conf'),
    'utf8',
  );
  const m = conf.match(/add_header Content-Security-Policy "([^"]+)" always;/);
  if (!m) throw new Error('No Content-Security-Policy in security-headers.conf');
  return m[1]!.replace(/\$host/g, new URL(origin).hostname);
}

test.setTimeout(600_000);
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
});

async function openWithPolicy(browser: Browser, origin: string) {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'],
    viewport: { width: 1440, height: 900 },
  });
  const csp = policyFor(origin);
  await ctx.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const res = await route.fetch();
    await route.fulfill({
      response: res,
      headers: { ...res.headers(), 'content-security-policy': csp },
    });
  });
  await ctx.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      w.__csp.push(
        `${e.effectiveDirective} blocked ${e.blockedURI || '(inline)'} at ${location.pathname}`,
      ),
    );
    sessionStorage.setItem('gals:permissions_granted', '1');
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key: string) {
      if (key === 'gals:permissions_granted') return;
      return remove.call(this, key);
    };
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      return key.startsWith('gals:eye-calibration-done:') ? '1' : get.call(this, key);
    };
  });
  const page = await ctx.newPage();
  const consoleViolations: string[] = [];
  page.on('console', (msg) => {
    if (/Content Security Policy/i.test(msg.text())) consoleViolations.push(msg.text());
  });
  await page
    .addLocatorHandler(page.locator('[data-testid^="collab-popup-"]').first(), async (pop) => {
      await pop
        .getByRole('button', { name: 'Close the question' })
        .click()
        .catch(() => {});
    })
    .catch(() => {});
  return { page, consoleViolations };
}

async function signIn(page: Page, origin: string, login: string) {
  await page.goto(`${origin}/login`);
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/(student|teacher|change-password|account)/, { timeout: 30_000 });
}

async function visitAll(page: Page, origin: string, paths: string[]) {
  for (const p of paths) {
    await page.goto(`${origin}${p}`);
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(3000);
  }
}

const violations = (page: Page) =>
  page.evaluate(() => (window as unknown as { __csp: string[] }).__csp ?? []);

test('student pages run under the policy with no violations', async ({ browser }) => {
  test.skip(!PASSWORD, 'E2E_COLLAB_PASSWORD not set');
  const { page, consoleViolations } = await openWithPolicy(browser, STUDENT_URL);
  await signIn(page, STUDENT_URL, STUDENT_LOGIN);
  const found: string[] = [];
  for (const p of STUDENT_PATHS) {
    await visitAll(page, STUDENT_URL, [p]);
    found.push(...(await violations(page)));
  }
  // The in-browser Python runtime (code practice): its script module loads and
  // its WebAssembly compiles under the policy ('self' + 'wasm-unsafe-eval').
  const python = await page.evaluate(async () => {
    await import(/* @vite-ignore */ '/pyodide/pyodide.asm.mjs');
    const wasm = await (await fetch('/pyodide/pyodide.asm.wasm')).arrayBuffer();
    const mod = await WebAssembly.compile(wasm);
    return WebAssembly.Module.exports(mod).length > 0;
  });
  expect(python).toBe(true);
  found.push(...(await violations(page)));
  expect([...found, ...consoleViolations]).toEqual([]);
});

test('staff pages run under the policy with no violations', async ({ browser }) => {
  test.skip(!PASSWORD, 'E2E_COLLAB_PASSWORD not set');
  const { page, consoleViolations } = await openWithPolicy(browser, STAFF_URL);
  await signIn(page, STAFF_URL, STAFF_LOGIN);
  const found: string[] = [];
  for (const p of STAFF_PATHS) {
    await visitAll(page, STAFF_URL, [p]);
    found.push(...(await violations(page)));
  }
  expect([...found, ...consoleViolations]).toEqual([]);
});

test('an injected inline script is blocked', async ({ browser }) => {
  const { page } = await openWithPolicy(browser, STUDENT_URL);
  await page.goto(`${STUDENT_URL}/login`);
  const ran = await page.evaluate(async () => {
    const s = document.createElement('script');
    s.textContent = 'window.__injected = true';
    document.body.appendChild(s);
    await new Promise((r) => setTimeout(r, 200));
    return (window as unknown as { __injected?: boolean }).__injected === true;
  });
  expect(ran).toBe(false);
});
