import { BadRequestException, Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { PrismaService } from '../prisma';
import { BlobService } from '../blob/blob.service';
import { CollabHomeService } from './collab-home.service';

export const PREVIEW_ROWS = 50;
const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF), enough for a preview. */
export function parseCsv(text: string, maxRows: number): { rows: string[][]; total: number } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let total = 0;
  const pushRow = () => {
    row.push(field);
    field = '';
    if (!(row.length === 1 && row[0] === '')) {
      total += 1;
      if (rows.length < maxRows) rows.push(row);
    }
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') pushRow();
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) pushRow();
  return { rows, total };
}

/**
 * Dataset previews (Prompt 5): the first rows of a CSV or XLSX resource as a
 * table, with the same access rules as downloads.
 */
@Injectable()
export class CollabPreviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blob: BlobService,
    private readonly home: CollabHomeService,
  ) {}

  async preview(resourceId: string, user: { id: string; role: string }) {
    await this.home.resourceDownload(resourceId, user); // access check (404 / 403)
    const r = await this.prisma.collabResource.findUnique({ where: { id: resourceId } });
    if (!r?.objectKey) throw new BadRequestException('This resource has no file to preview.');
    const name = r.objectKey.toLowerCase();
    const isCsv = name.endsWith('.csv');
    const isXlsx = name.endsWith('.xlsx');
    if (!isCsv && !isXlsx)
      throw new BadRequestException('Previews are available for CSV and XLSX files.');
    if ((r.sizeBytes ?? 0) > PREVIEW_MAX_BYTES)
      throw new BadRequestException('This file is too large to preview. Please download it.');
    const { body } = await this.blob.get(r.objectKey);
    if (isCsv) {
      const { rows, total } = parseCsv(body.toString('utf8'), PREVIEW_ROWS + 1);
      const [columns = [], ...data] = rows;
      return {
        columns,
        rows: data,
        totalRows: Math.max(0, total - 1),
        truncated: total - 1 > data.length,
      };
    }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(body as unknown as ArrayBuffer);
    const sheet = wb.worksheets[0];
    if (!sheet) return { columns: [], rows: [], totalRows: 0, truncated: false };
    const all: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      if (all.length > PREVIEW_ROWS) return;
      const values = (row.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return '';
        if (typeof v === 'object' && 'result' in (v as object))
          return String((v as { result: unknown }).result ?? '');
        if (typeof v === 'object' && 'text' in (v as object))
          return String((v as { text: unknown }).text ?? '');
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        return String(v);
      });
      all.push(values);
    });
    const [columns = [], ...data] = all;
    const totalRows = Math.max(0, sheet.actualRowCount - 1);
    return {
      columns,
      rows: data.slice(0, PREVIEW_ROWS),
      totalRows,
      truncated: totalRows > PREVIEW_ROWS,
      sheet: sheet.name,
    };
  }
}
