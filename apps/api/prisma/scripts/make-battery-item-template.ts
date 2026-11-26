/**
 * Write the item bank template (docs/assessment/battery_item_bank_template.xlsx):
 * sheet "Items" with the importer's columns and one PLACEHOLDER example row
 * per format, and sheet "How to fill" with the cell syntax and rules.
 *
 *   pnpm run make:battery-item-template -- [--out ../../docs/assessment/battery_item_bank_template.xlsx]
 */
import ExcelJS from 'exceljs';
import * as path from 'path';
import { ITEM_COLUMNS } from '../../src/battery/items';
import { blueprintCells, placeholderRow } from '../../src/battery/blueprint';

const HOW: Array<[string, string]> = [
  [
    'Status',
    'Draft v0, pending SME review and pilot. The example rows are PLACEHOLDERS: replace them.',
  ],
  ['One row', 'One version of one item. Change anything but status → new version (version + 1).'],
  ['item_id', 'Stable id, e.g. S2.K9-A-1 or TN-F01-T1. Never reuse an id for a different item.'],
  ['form', 'A, B or C (targets); A or B (prerequisites); T1 or T2 (T-near).'],
  ['isomorph_set', '1, 2 or 3 (T-near: 1).'],
  [
    'kc_ids',
    'KC ids from the KC map, separated by ";". 1 to 3. A prerequisite KC is always alone.',
  ],
  ['kc_role', 'target or prerequisite (must match the KCs).'],
  ['solo_level', 'Unistructural, Multistructural, Relational or Extended abstract.'],
  ['format', 'SELECT, VERIFY, SEQUENCE, FIX or SCENARIO (SCENARIO = T-near only).'],
  ['options: SELECT', 'Four lines: "A. …", "B. …", "C. …", "D. …".'],
  [
    'options: VERIFY',
    'Four reason lines "A. …" to "D. …". The first tier is always "Correct / Not correct".',
  ],
  ['options: SCENARIO', 'Tier 1 lines "1A. …" (2 to 4) and tier 2 lines "2A. …" (2 to 4).'],
  [
    'options: SEQUENCE',
    'Four or five step lines "A. …" in the order shown to the learner (not the correct order).',
  ],
  ['options: FIX', 'Empty, or "maxChars: 1200".'],
  [
    'key',
    'SELECT "C" · VERIFY "Not correct; B" · SCENARIO "1B; 2D" · SEQUENCE "C, A, D, B" · FIX empty.',
  ],
  [
    'distractor_rationale',
    'One line per distractor: "B: misconception text [slide]" (source: slide, theory or drafted).',
  ],
  ['rubric', 'FIX only: "0: …", "1: …", "2: …", "3: …" (all four anchors).'],
  ['t_near', 'yes or no.'],
  ['model_dependent', 'No, Low or High (High items are re-verified quarterly).'],
  ['est_difficulty', 'Expected proportion correct, 0 to 1 (optional).'],
  ['est_seconds', 'Expected seconds (optional).'],
  ['status', 'DRAFT, SME_REVIEWED, PILOTED or RETIRED.'],
  ['version', 'Whole number from 1.'],
  ['family', 'Optional: item family (F01 … F16). Required for T-near items.'],
  [
    'Exclusion list',
    'The importer warns when an item shares 8 or more words with a course practice item, or uses a named course scenario.',
  ],
  ['Never', 'Item stems starting "PLACEHOLDER — not for use" are refused in production.'],
];

async function main() {
  const i = process.argv.indexOf('--out');
  const out = path.resolve(
    i >= 0
      ? process.argv[i + 1]!
      : path.resolve(__dirname, '../../../../docs/assessment/battery_item_bank_template.xlsx'),
  );
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Items');
  const cols = [...ITEM_COLUMNS, 'family'];
  ws.addRow(cols);
  ws.getRow(1).font = { bold: true };
  const cells = blueprintCells();
  const examples = ['SELECT', 'VERIFY', 'SEQUENCE', 'FIX', 'SCENARIO'].map(
    (f) => cells.find((c) => c.format === f)!,
  );
  examples.forEach((c, n) => {
    const r = placeholderRow(c, n + 2) as Record<string, string>;
    ws.addRow(cols.map((k) => r[k] ?? ''));
  });
  ws.columns.forEach((c) => {
    c.width = 24;
    c.alignment = { wrapText: true, vertical: 'top' };
  });
  const how = wb.addWorksheet('How to fill');
  how.addRow(['Column or rule', 'What to write']).font = { bold: true };
  for (const r of HOW) how.addRow(r);
  how.getColumn(1).width = 24;
  how.getColumn(2).width = 110;
  await wb.xlsx.writeFile(out);
  console.log(`wrote ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
