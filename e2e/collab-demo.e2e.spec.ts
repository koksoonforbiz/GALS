/**
 * Collaborative project course demo (Prompt 3): a demo student signs in with
 * the same rules as everyone else (temporary password changed at first
 * sign-in, two-factor sign-in set up with an authenticator code computed from
 * the secret the server issues; no bypass), then reaches the course and sees
 * the project, the group and the material.
 *
 * Needs the local stack with COLLAB_ENABLED=true and the demo seed
 * (pnpm --filter @ats/api collab:seed-demo -- --actor-email <admin>), and:
 *   E2E_BASE_URL                student door, e.g. http://localhost:5180
 *   E2E_COLLAB_DEMO_LOGIN       e.g. demo.collab01
 *   E2E_COLLAB_DEMO_PASSWORD    its current (temporary) password
 *   E2E_COLLAB_NEW_PASSWORD     a new password that meets the policy
 * The test changes the account's password and enrols TOTP: use a local or
 * test database only.
 */
import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'crypto';

const LOGIN = process.env.E2E_COLLAB_DEMO_LOGIN;
const PASSWORD = process.env.E2E_COLLAB_DEMO_PASSWORD;
const NEW_PASSWORD = process.env.E2E_COLLAB_NEW_PASSWORD;

test.use({
  baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
  permissions: ['camera', 'microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});
test.skip(
  !LOGIN || !PASSWORD || !NEW_PASSWORD,
  'set E2E_COLLAB_DEMO_LOGIN, _PASSWORD and E2E_COLLAB_NEW_PASSWORD',
);

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits) from a base32 secret: what an authenticator app computes. */
function totp(secretBase32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secretBase32.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const h = createHmac('sha1', key).update(counter).digest();
  const offset = h[h.length - 1]! & 0x0f;
  const code = (h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

async function signIn(page: Page, login: string, password: string) {
  await page.goto('/student.html');
  await page.getByPlaceholder('you@example.com or your login ID').fill(login);
  await page.getByLabel('Password').fill(password);
  await page.keyboard.press('Enter');
}

test('demo student: password change, TOTP enrolment, then the collab course', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('gals:permissions_granted', '1'));
  await signIn(page, LOGIN!, PASSWORD!);

  // 1. Temporary password: the forced change, exactly as for real students.
  await page.waitForURL(/change-password/, { timeout: 20_000 });
  await page.getByLabel('Current password', { exact: true }).fill(PASSWORD!);
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD!);
  await page.getByLabel('Confirm new password').fill(NEW_PASSWORD!);
  await page.getByRole('button', { name: /change password|update password|save/i }).click();
  await page.waitForURL((u) => !/change-password/.test(u.pathname), { timeout: 20_000 });

  // 2. Two-factor sign-in with an authenticator code computed from the secret
  //    the server issued (the same path a phone app takes).
  const enrolled = await page.evaluate(async () => {
    const token = localStorage.getItem('token');
    const res = await fetch('/api/auth/2fa/totp/setup', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: res.status, body: (await res.json()) as { secret?: string } };
  });
  expect(enrolled.status).toBeLessThan(300);
  const code = totp(enrolled.body.secret!);
  const confirmed = await page.evaluate(async (c) => {
    const token = localStorage.getItem('token');
    const res = await fetch('/api/auth/2fa/totp/setup/confirm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: c }),
    });
    return res.status;
  }, code);
  expect(confirmed).toBeLessThan(300);

  // 3. Sign in again: password, then the authenticator code.
  await page.evaluate(() => localStorage.clear());
  await signIn(page, LOGIN!, NEW_PASSWORD!);
  const codeBox = page.getByLabel('6-digit code');
  await codeBox.waitFor({ timeout: 20_000 });
  await codeBox.fill(totp(enrolled.body.secret!));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/student/, { timeout: 20_000 });

  // 4. The collab course: project, group and material.
  const courseId = await page.evaluate(async () => {
    const res = await fetch('/api/enrollments/my', {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    const rows = (await res.json()) as Array<{ course: { id: string; title: string } }>;
    return rows.find((r) => r.course.title === 'Collaborative Project (Demo)')?.course.id;
  });
  expect(courseId).toBeTruthy();
  await page.goto(`/student/courses/${courseId}`);
  const skip = page.getByRole('button', { name: 'Skip', exact: true });
  if (
    await skip.waitFor({ timeout: 6_000 }).then(
      () => true,
      () => false,
    )
  )
    await skip.click();
  await expect(page.getByTestId('collab-home')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('collab-group')).toContainText('Group A');
  await expect(page.getByTestId('collab-group').locator('li')).toHaveCount(4);
  await expect(page.getByText('Project brief')).toBeVisible();
  await expect(page.getByText('Quarterly figures 2023 to 2026')).toBeVisible();
  const download = await page.evaluate(async (id) => {
    const home = await (
      await fetch(`/api/collab/courses/${id}/home`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
      })
    ).json();
    const r = await fetch(`/api/collab/resources/${home.project.resources[0].id}/download`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    return { status: r.status, url: ((await r.json()) as { url: string }).url };
  }, courseId);
  expect(download.status).toBe(200);
  expect(download.url).toMatch(/^\/s3\//);
});
