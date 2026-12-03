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

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
export function isImageExtension(ext: string): boolean {
  return IMAGE_EXTENSIONS.has(ext);
}

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

/** HEIC/HEIF photos (ISO base media "ftyp" box with a HEIF brand). */
export function isHeif(buf: Buffer): boolean {
  if (!startsWith(buf, [0x66, 0x74, 0x79, 0x70], 4)) return false;
  const brand = buf.subarray(8, 12).toString('latin1');
  return ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1', 'avif'].includes(brand);
}

/**
 * Magic-byte check (Prompt 6): the content must really be the type its name
 * says. Office files are ZIP (OOXML, must contain [Content_Types].xml) or
 * OLE (legacy); text files must not contain NUL bytes or start like an
 * executable, archive or script.
 */
export function contentMatches(ext: string, buf: Buffer): boolean {
  switch (ext) {
    case 'png':
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpg':
    case 'jpeg':
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case 'gif':
      return (
        buf.subarray(0, 6).toString('latin1') === 'GIF87a' ||
        buf.subarray(0, 6).toString('latin1') === 'GIF89a'
      );
    case 'webp':
      return (
        buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
        buf.subarray(8, 12).toString('latin1') === 'WEBP'
      );
    case 'pdf':
      return buf.subarray(0, 5).toString('latin1') === '%PDF-';
    case 'docx':
    case 'xlsx':
    case 'pptx':
      return (
        startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) &&
        buf.includes('[Content_Types].xml', 0, 'latin1')
      );
    case 'doc':
    case 'xls':
    case 'ppt':
      return startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case 'csv':
    case 'txt':
    case 'md': {
      const head = buf.subarray(0, 8192);
      if (head.includes(0)) return false;
      const start = head.subarray(0, 4).toString('latin1');
      return !(
        start.startsWith('MZ') ||
        start.startsWith('PK') ||
        start === '\x7fELF' ||
        start.startsWith('#!')
      );
    }
    default:
      return false;
  }
}
