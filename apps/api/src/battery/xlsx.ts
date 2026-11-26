/**
 * Read a workbook sheet as rows keyed by header text (exceljs). Cell values
 * are flattened to plain strings: rich text joined, formulas replaced by
 * their result, hyperlinks by their text, dates as ISO strings.
 */
import ExcelJS from 'exceljs';

export type SheetRow = Record<string, string> & { __row: string };

export function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('text' in v && typeof v.text === 'string') return v.text;
    if ('result' in v) return cellText((v as { result?: ExcelJS.CellValue }).result ?? null);
    if ('error' in v) return '';
  }
  return String(v);
}

export async function readWorkbook(file: string | Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  if (typeof file === 'string') await wb.xlsx.readFile(file);
  else await wb.xlsx.load(file as unknown as ArrayBuffer);
  return wb;
}

/**
 * Rows of one sheet. `headerRow` is the 1-based row with the column names;
 * empty rows are skipped. `__row` is the sheet row number, for error messages.
 */
export function sheetRows(wb: ExcelJS.Workbook, sheetName: string, headerRow = 1): SheetRow[] {
  const ws = wb.getWorksheet(sheetName);
  if (!ws) throw new Error(`Sheet "${sheetName}" not found`);
  const headers: string[] = [];
  ws.getRow(headerRow).eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = cellText(cell.value).trim();
  });
  const out: SheetRow[] = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const rec: Record<string, string> = {};
    let any = false;
    headers.forEach((h, col) => {
      if (!h) return;
      const t = cellText(row.getCell(col).value).trim();
      rec[h] = t;
      if (t) any = true;
    });
    if (any) out.push({ ...rec, __row: String(r) } as SheetRow);
  }
  return out;
}

/** The text of every non-empty row of a sheet (no header), for free-form sheets. */
export function sheetLines(wb: ExcelJS.Workbook, sheetName: string): string[][] {
  const ws = wb.getWorksheet(sheetName);
  if (!ws) throw new Error(`Sheet "${sheetName}" not found`);
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cells[col - 1] = cellText(cell.value).trim();
    });
    out.push(cells.map((c) => c ?? ''));
  });
  return out;
}
