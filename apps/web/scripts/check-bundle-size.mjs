#!/usr/bin/env node
// Bundle-size guard (docs/collab/CONTEXT.md, isolation contract 5): the
// student and staff entry chunks may not grow by more than limitBytes over
// bundle-baseline.json. Run after `build:student` and `build:admin`.
//   node scripts/check-bundle-size.mjs
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = JSON.parse(readFileSync(join(web, 'bundle-baseline.json'), 'utf8'));
let failed = false;

for (const [dist, before] of Object.entries(baseline.entries)) {
  const html = join(web, dist, 'index.html');
  if (!existsSync(html)) {
    console.error(`${dist}: not built (run the ${dist === 'dist-student' ? 'build:student' : 'build:admin'} script first)`);
    failed = true;
    continue;
  }
  const m = readFileSync(html, 'utf8').match(/<script[^>]+type="module"[^>]+src="\/assets\/([^"]+\.js)"/);
  if (!m) {
    console.error(`${dist}: entry script not found in index.html`);
    failed = true;
    continue;
  }
  const size = statSync(join(web, dist, 'assets', m[1])).size;
  const growth = size - before;
  // Per-entry limits (bundle-baseline.json `limits`, each with a recorded decision).
  const limit = baseline.limits?.[dist] ?? baseline.limitBytes;
  const ok = growth <= limit;
  const collab = readdirSync(join(web, dist, 'assets')).filter((f) => /^Collab/.test(f));
  console.log(
    `${ok ? 'OK  ' : 'FAIL'} ${dist}: entry ${m[1]} ${size} bytes (${growth >= 0 ? '+' : ''}${growth} vs ${before}, limit +${limit})` +
      (collab.length ? `; lazy collab chunks: ${collab.join(', ')}` : ''),
  );
  if (!ok) failed = true;
}
process.exit(failed ? 1 : 0);
