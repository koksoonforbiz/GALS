#!/usr/bin/env node
// Collaborative project course: checks the WebSocket path and route prefix
// wiring that check-route-coverage.mjs does not cover (it only sees HTTP
// controller routes). docs/collab/INTEGRATION_POINTS.md, I7 and I11.
//   1. snippets/collab.conf proxies ^~ /collab/ with WebSocket upgrade
//      headers, long timeouts, X-GALS-Door, and 404 when the container is absent.
//   2. gals.conf.template includes it in both the public and the private server.
//   3. The public allowlist denies /api/collab/admin/ and allows /api/collab/.
//   4. api-classification.md documents both WebSocket paths.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const problems = [];
const need = (cond, msg) => cond || problems.push(msg);

const snippet = read('deploy/nginx/snippets/collab.conf');
need(/location \^~ \/collab\/ \{/.test(snippet), 'collab.conf: missing "location ^~ /collab/"');
need(/proxy_set_header Upgrade \$http_upgrade;/.test(snippet), 'collab.conf: missing Upgrade header');
need(/proxy_set_header Connection "upgrade";/.test(snippet), 'collab.conf: missing Connection upgrade');
need(/proxy_set_header X-GALS-Door \$gals_door;/.test(snippet), 'collab.conf: missing X-GALS-Door');
need(/proxy_read_timeout 3600s;/.test(snippet), 'collab.conf: read timeout must be 3600s');
need(/set \$gals_collab_upstream /.test(snippet), 'collab.conf: upstream must be a variable (nginx must start without the container)');
need(/error_page 502 503 504 =404/.test(snippet), 'collab.conf: absent container must answer 404');

const tpl = read('deploy/nginx/templates/gals.conf.template');
const servers = tpl.split(/\nserver \{/).slice(1);
const pub = servers.find((s) => /set \$gals_door public;/.test(s)) ?? '';
const priv = servers.find((s) => /set \$gals_door private;/.test(s)) ?? '';
need(pub.includes('snippets/collab.conf;'), 'template: public server does not include collab.conf');
need(priv.includes('snippets/collab.conf;'), 'template: private server does not include collab.conf');

const allow = read('deploy/nginx/snippets/public-api-allowlist.conf');
need(/location \^~ \/api\/collab\/admin\/\s+\{ return 404; \}/.test(allow), 'allowlist: /api/collab/admin/ must return 404 on the public door');
need(/location \^~ \/api\/collab\/\s+\{ include /.test(allow), 'allowlist: /api/collab/ is not proxied');

const cls = read('docs/two-door/api-classification.md');
need(cls.includes('/collab/doc') && cls.includes('/collab/rt'), 'api-classification.md: document /collab/doc and /collab/rt');

if (problems.length) {
  console.error('collab path check FAILED:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}
console.log('OK — collab WebSocket path and /api/collab prefix wired on both doors.');
