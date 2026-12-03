import { BadRequestException } from '@nestjs/common';

/**
 * File types a collab course accepts (DESIGN.md section 8): images, PDF,
 * Office documents, CSV and plain text. Everything else (executables,
 * archives, scripts) is refused. Checked by extension AND declared MIME type;
 * Prompt 6 adds magic-byte checks and image metadata stripping for chat
 * attachments.
 */
const ALLOWED: Record<string, string[]> = {
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  pdf: ['application/pdf'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  doc: ['application/msword'],
  xls: ['application/vnd.ms-excel'],
  ppt: ['application/vnd.ms-powerpoint'],
  csv: ['text/csv', 'application/vnd.ms-excel', 'text/plain'],
  txt: ['text/plain'],
  md: ['text/markdown', 'text/plain'],
};

export const DATASET_EXTENSIONS = new Set(['csv', 'xlsx', 'xls']);

export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m?.[1] ? m[1].toLowerCase() : '';
}

/** Throws 400 unless the file's extension and MIME type are on the list. */
export function assertAllowedFile(originalName: string, mime: string): string {
  const ext = fileExtension(originalName);
  const allowed = ALLOWED[ext];
  if (!allowed) throw new BadRequestException(`Files of type ".${ext || '?'}" are not allowed.`);
  if (!allowed.includes(mime) && mime !== 'application/octet-stream') {
    throw new BadRequestException(`The file type does not match its name (${mime}).`);
  }
  return ext;
}

/** Storage-safe file name: letters, digits, dot, dash, underscore. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_');
  return cleaned.slice(-120) || 'file';
}
