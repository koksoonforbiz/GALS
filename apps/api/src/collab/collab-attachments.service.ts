import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { CollabAttachment } from '@prisma/client';
import { PrismaService } from '../prisma';
import { BlobService } from '../blob/blob.service';
import { MalwareScanService } from '../rag/shared/malware-scan.service';
import { CollabDocsService, type CollabUser } from './collab-docs.service';
import { CollabRealtimeService } from './collab-realtime.service';
import {
  assertAllowedFile,
  contentMatches,
  isHeif,
  isImageExtension,
  safeFileName,
} from './collab-files';

export interface UploadedChatFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** What the browser sees about an attachment (never the storage key). */
export function attachmentDto(a: CollabAttachment) {
  const removed = !!a.removedAt;
  return {
    id: a.id,
    originalName: removed ? 'Removed file' : a.originalName,
    mime: a.mime,
    sizeBytes: a.sizeBytes,
    width: a.width,
    height: a.height,
    isImage: a.mime.startsWith('image/'),
    removed,
    pinned: !!a.pinnedAt && !removed,
    uploadedBy: a.uploadedBy,
    createdAt: a.createdAt,
  };
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * Chat attachments (Prompt 6, DESIGN.md section 8):
 *  1. size limit from collab_course_config.attachment_max_mb (default 20);
 *  2. allowed types by extension, declared MIME type and content (magic bytes);
 *     executables, archives and scripts refused; HEIC refused with a hint;
 *  3. ClamAV scan, failing closed (scanner down = upload refused). Only for
 *     local development, COLLAB_ALLOW_UNSCANNED=true accepts files when no
 *     scanner is configured (never with NODE_ENV=production);
 *  4. images re-encoded so EXIF, GPS and other metadata are removed (D6);
 *  5. stored in MinIO under collab/{course}/groups/{group}/attachments/.
 */
@Injectable()
export class CollabAttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blob: BlobService,
    private readonly scanner: MalwareScanService,
    private readonly docs: CollabDocsService,
    private readonly realtime: CollabRealtimeService,
  ) {}

  private async scan(file: UploadedChatFile): Promise<'clean' | 'not_scanned'> {
    const r = await this.scanner.scanBufferStrict(file.buffer, file.originalname);
    if (r.status === 'clean') return 'clean';
    if (r.status === 'infected') {
      throw new BadRequestException('This file was blocked by the virus scanner.');
    }
    const devBypass =
      r.status === 'unavailable' &&
      process.env.NODE_ENV !== 'production' &&
      process.env.COLLAB_ALLOW_UNSCANNED === 'true';
    if (devBypass) return 'not_scanned';
    throw new ServiceUnavailableException(
      'Files cannot be checked for viruses right now, so they cannot be shared. Please try again later.',
    );
  }

  /** Re-encode an image in its own format: drops EXIF, GPS, XMP and ICC metadata. */
  static async stripImage(
    buf: Buffer,
    ext: string,
  ): Promise<{ data: Buffer; width: number; height: number }> {
    // Loaded on first use: the API must start (and serve every other course)
    // even if the native image library were missing from an image build.
    const { default: sharp } = await import('sharp');
    const animated = ext === 'gif' || ext === 'webp';
    let img = sharp(buf, { animated, limitInputPixels: 60_000_000 });
    if (ext === 'jpg' || ext === 'jpeg') img = img.rotate(); // apply the EXIF orientation before it is dropped
    if (ext === 'png') img = img.png();
    else if (ext === 'gif') img = img.gif();
    else if (ext === 'webp') img = img.webp({ quality: 90 });
    else img = img.jpeg({ quality: 90 });
    const { data, info } = await img.toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.pageHeight ?? info.height };
  }

  async upload(groupId: string, user: CollabUser, file: UploadedChatFile | undefined) {
    if (!file) throw new BadRequestException('No file provided');
    const { courseId, access } = await this.docs.groupAccess(groupId, user);
    if (access !== 'write') throw new ForbiddenException('Read only');
    const config = await this.prisma.collabCourseConfig.findUnique({ where: { courseId } });
    const maxMb = config?.attachmentMaxMb ?? 20;
    if (file.size > maxMb * 1024 * 1024)
      throw new BadRequestException(`Files can be at most ${maxMb} MB.`);
    if (isHeif(file.buffer) || /\.(heic|heif)$/i.test(file.originalname)) {
      throw new BadRequestException(
        'HEIC photos are not supported. Please share the photo as JPEG.',
      );
    }
    const ext = assertAllowedFile(file.originalname, file.mimetype);
    if (!contentMatches(ext, file.buffer)) {
      throw new BadRequestException(`This file is not a real .${ext} file.`);
    }
    const scanStatus = await this.scan(file);

    let body = file.buffer;
    let mime = file.mimetype;
    let width: number | null = null;
    let height: number | null = null;
    let metadataStripped = false;
    if (isImageExtension(ext)) {
      try {
        const out = await CollabAttachmentsService.stripImage(file.buffer, ext);
        body = out.data;
        width = out.width;
        height = out.height;
        mime = IMAGE_MIME[ext]!;
        metadataStripped = true;
      } catch {
        throw new BadRequestException('This image could not be read.');
      }
    }
    const key = `collab/${courseId}/groups/${groupId}/attachments/${randomUUID()}-${safeFileName(file.originalname)}`;
    await this.blob.put({ key, body, contentType: mime });
    const row = await this.prisma.collabAttachment.create({
      data: {
        groupId,
        uploadedBy: user.id,
        objectKey: key,
        originalName: file.originalname.slice(0, 200),
        mime,
        sizeBytes: body.length,
        sha256: createHash('sha256').update(body).digest('hex'),
        scanStatus,
        metadataStripped,
        width,
        height,
      },
    });
    return attachmentDto(row);
  }

  private async find(attachmentId: string, user: CollabUser) {
    const a = await this.prisma.collabAttachment.findUnique({ where: { id: attachmentId } });
    if (!a) throw new NotFoundException();
    const access = await this.docs.groupAccess(a.groupId, user);
    return { a, ...access };
  }

  /** Short-lived link after the membership check. */
  async download(attachmentId: string, user: CollabUser) {
    const { a } = await this.find(attachmentId, user);
    if (a.removedAt || !a.objectKey) throw new GoneException('This file was removed.');
    return {
      url: await this.blob.getPresignedDownloadUrl({ key: a.objectKey, expiresIn: 300 }),
      attachment: attachmentDto(a),
    };
  }

  /** Pin to (or unpin from) the group's resources. */
  async pin(attachmentId: string, user: CollabUser, pinned: boolean) {
    const { a, access } = await this.find(attachmentId, user);
    if (access !== 'write') throw new ForbiddenException('Read only');
    if (a.removedAt) throw new GoneException('This file was removed.');
    const row = await this.prisma.collabAttachment.update({
      where: { id: a.id },
      data: pinned
        ? { pinnedAt: new Date(), pinnedBy: user.id }
        : { pinnedAt: null, pinnedBy: null },
    });
    await this.realtime.publish(a.groupId, { type: 'attachments:update', id: a.id });
    return attachmentDto(row);
  }

  async list(groupId: string, user: CollabUser, pinnedOnly: boolean) {
    await this.docs.groupAccess(groupId, user);
    const rows = await this.prisma.collabAttachment.findMany({
      where: { groupId, removedAt: null, ...(pinnedOnly ? { pinnedAt: { not: null } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map(attachmentDto);
  }

  /** Staff, on request: the stored file is deleted, the row stays, a security event is written. */
  async staffRemove(groupId: string, attachmentId: string, staff: CollabUser, reason: string) {
    const a = await this.prisma.collabAttachment.findUnique({ where: { id: attachmentId } });
    if (!a || a.groupId !== groupId) throw new NotFoundException();
    if (a.objectKey) await this.blob.delete(a.objectKey);
    const [row] = await this.prisma.$transaction([
      this.prisma.collabAttachment.update({
        where: { id: a.id },
        data: {
          objectKey: null,
          pinnedAt: null,
          removedAt: new Date(),
          removedBy: staff.id,
          removalReason: reason,
        },
      }),
      this.prisma.securityEvent.create({
        data: {
          type: 'COLLAB_CONTENT_REMOVED',
          userId: staff.id,
          metadata: {
            kind: 'chat_attachment',
            groupId,
            attachmentId,
            uploadedBy: a.uploadedBy,
            sha256: a.sha256,
            reason,
          },
        },
      }),
    ]);
    await this.realtime.publish(groupId, { type: 'attachments:update', id: a.id });
    return attachmentDto(row);
  }
}
