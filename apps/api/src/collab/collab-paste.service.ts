import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma';
import { CollabDocsService, type CollabUser } from './collab-docs.service';
import { CollabAiService } from './collab-ai.service';
import { CollabRealtimeService } from './collab-realtime.service';
import { matchHash, normaliseForMatch, pasteSimilarity } from './ai-match';
import {
  htmlSourceHints,
  markerFromHtml,
  parseMarker,
  parseWebUrl,
  type GalsMarker,
} from './paste-hints';

export const PASTE_RECORD_MIN_CHARS = 20;
export const SOURCE_KINDS = ['website', 'ai_outside', 'notes', 'textbook', 'other'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
const EXTENSION_WINDOW_MS = 2 * 60 * 60 * 1000;

type Method = 'own_ai' | 'extension' | 'internal' | 'html_hint' | 'manual' | 'unknown';

const b64 = (b: Uint8Array | null) => (b ? Buffer.from(b).toString('base64') : null);
const bytes = (s?: string) => (s ? new Uint8Array(Buffer.from(s, 'base64')) : null);

/**
 * Paste provenance and the group's Sources (Prompt 8). The browser reports
 * each paste of 20+ characters (text, the clipboard HTML, any GALS marker and
 * the pasted range); the source is worked out here, in order:
 *   1. the student's own AI replies (Prompt 7 matching; also an AI link);
 *   2. a copy event from the optional browser extension (same student,
 *      same normalised text, last 2 hours);
 *   3. a GALS marker: copied from another document of the group or the chat
 *      (certain, so it comes before the HTML guesses: DESIGN.md D17);
 *   4. hints inside the pasted HTML (paste-hints.ts), lower confidence;
 *   5. a match with a recent group chat message;
 *   6. otherwise unknown (the student may add the source with one tap).
 * The paste itself is never blocked: this runs after it, in the background.
 */
@Injectable()
export class CollabPasteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: CollabDocsService,
    private readonly ai: CollabAiService,
    private readonly realtime: CollabRealtimeService,
  ) {}

  private async writable(groupId: string, user: CollabUser) {
    const a = await this.docs.groupAccess(groupId, user);
    if (a.access !== 'write' || user.role !== 'student') throw new ForbiddenException('Read only');
    return a;
  }

  private async upsertSource(
    groupId: string,
    userId: string,
    s: {
      kind: SourceKind;
      url: string | null;
      domain: string | null;
      title: string | null;
      via: 'paste' | 'manual';
    },
  ) {
    if (s.url) {
      return this.prisma.collabSource.upsert({
        where: { groupId_url: { groupId, url: s.url } },
        create: {
          groupId,
          kind: s.kind,
          url: s.url,
          domain: s.domain,
          title: s.title,
          addedBy: userId,
          addedVia: s.via,
        },
        update: s.title ? { title: s.title } : {},
      });
    }
    if (s.domain && s.kind === 'website') {
      const found = await this.prisma.collabSource.findFirst({
        where: { groupId, domain: s.domain, url: null, kind: 'website' },
      });
      if (found) return found;
    }
    return this.prisma.collabSource.create({
      data: {
        groupId,
        kind: s.kind,
        url: null,
        domain: s.domain,
        title: s.title,
        addedBy: userId,
        addedVia: s.via,
      },
    });
  }

  private async names(ids: string[]) {
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private async dtos(
    rows: Array<{
      id: string;
      documentId: string;
      userId: string;
      method: string;
      sourceUrl: string | null;
      sourceDomain: string | null;
      sourceTitle: string | null;
      confidence: number;
      internalRef: string | null;
      positionRel: Uint8Array | null;
      endRel: Uint8Array | null;
      length: number;
      createdAt: Date;
    }>,
  ) {
    const nameOf = await this.names(rows.map((r) => r.userId));
    const docIds = rows
      .map((r) => (r.internalRef?.startsWith('document:') ? r.internalRef.slice(9) : null))
      .filter((x): x is string => !!x);
    const docs = docIds.length
      ? await this.prisma.collabDocument.findMany({
          where: { id: { in: docIds } },
          select: { id: true, title: true },
        })
      : [];
    const docTitle = new Map(docs.map((d) => [d.id, d.title]));
    return rows.map((r) => ({
      id: r.id,
      documentId: r.documentId,
      userId: r.userId,
      author: nameOf.get(r.userId) ?? 'Member',
      method: r.method,
      sourceUrl: r.sourceUrl,
      sourceDomain: r.sourceDomain,
      sourceTitle: r.internalRef?.startsWith('document:')
        ? (docTitle.get(r.internalRef.slice(9)) ?? r.sourceTitle)
        : r.sourceTitle,
      confidence: r.confidence,
      internalRef: r.internalRef,
      startRel: b64(r.positionRel),
      endRel: b64(r.endRel),
      length: r.length,
      createdAt: r.createdAt,
    }));
  }

  /** Work out and record the source of one paste. */
  async record(
    groupId: string,
    user: CollabUser,
    dto: {
      documentId: string;
      text: string;
      html?: string;
      marker?: unknown;
      startRel?: string;
      endRel?: string;
      ownHost?: string;
      sessionId?: string;
    },
  ) {
    await this.writable(groupId, user);
    const doc = await this.prisma.collabDocument.findUnique({ where: { id: dto.documentId } });
    if (!doc || doc.groupId !== groupId || doc.archivedAt)
      throw new BadRequestException('Unknown document.');
    const normalised = normaliseForMatch(dto.text);
    if (normalised.length < PASTE_RECORD_MIN_CHARS) return { recorded: false as const };
    const marker: GalsMarker | null = parseMarker(dto.marker) ?? markerFromHtml(dto.html ?? '');
    // Moving text within the same document is editing, not a source.
    if (marker?.kind === 'document' && marker.id === doc.id) return { recorded: false as const };
    const hash = matchHash(dto.text);

    let method: Method = 'unknown';
    let confidence = 0;
    let sourceUrl: string | null = null;
    let sourceDomain: string | null = null;
    let sourceTitle: string | null = null;
    let internalRef: string | null = null;
    let aiLinkId: string | null = null;
    let sourceId: string | null = null;

    // 1. Own AI replies.
    const ai = await this.ai.pasteMatch(groupId, user, {
      documentId: doc.id,
      text: dto.text,
      positionRel: dto.startRel,
    });
    if (ai.matched) {
      method = 'own_ai';
      confidence = ai.similarity;
      sourceTitle = 'My AI assistant';
      aiLinkId = ai.linkId;
    }

    // 2. Browser extension copy events.
    if (method === 'unknown') {
      const copy = await this.prisma.collabCopyEvent.findFirst({
        where: {
          userId: user.id,
          textHash: hash,
          createdAt: { gte: new Date(Date.now() - EXTENSION_WINDOW_MS) },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (copy) {
        method = 'extension';
        confidence = 0.95;
        sourceUrl = copy.url;
        sourceDomain = copy.domain;
        sourceTitle = copy.title;
      }
    }

    // 3. GALS marker: another document of this group, or the group chat.
    if (method === 'unknown' && marker) {
      if (marker.kind === 'document' && marker.id) {
        const other = await this.prisma.collabDocument.findUnique({ where: { id: marker.id } });
        if (other && other.groupId === groupId) {
          method = 'internal';
          confidence = 1;
          internalRef = `document:${other.id}`;
          sourceTitle = other.title;
        }
      } else if (marker.kind === 'chat' && marker.groupId === groupId) {
        method = 'internal';
        confidence = 1;
        internalRef = 'chat';
        sourceTitle = 'Group chat';
      }
    }

    // 4. Hints in the pasted HTML.
    if (method === 'unknown' && dto.html) {
      const hint = htmlSourceHints(dto.html, dto.ownHost ? [dto.ownHost] : []);
      if (hint) {
        method = 'html_hint';
        confidence = hint.confidence;
        sourceUrl = hint.url;
        sourceDomain = hint.domain;
        sourceTitle = hint.title;
      }
    }

    // 5. Text that matches a recent group chat message.
    if (method === 'unknown') {
      const recent = await this.prisma.collabChatMessage.findMany({
        where: { groupId, deletedAt: null, removedByStaffAt: null },
        orderBy: { seq: 'desc' },
        take: 500,
        select: { body: true },
      });
      if (recent.some((m) => pasteSimilarity(dto.text, m.body) >= 0.9)) {
        method = 'internal';
        confidence = 0.7;
        internalRef = 'chat';
        sourceTitle = 'Group chat';
      }
    }

    if ((method === 'extension' || method === 'html_hint') && (sourceUrl || sourceDomain)) {
      const s = await this.upsertSource(groupId, user.id, {
        kind: 'website',
        url: sourceUrl,
        domain: sourceDomain,
        title: sourceTitle,
        via: 'paste',
      });
      sourceId = s.id;
    }

    const row = await this.prisma.collabPasteProvenance.create({
      data: {
        documentId: doc.id,
        groupId,
        userId: user.id,
        sessionId: dto.sessionId ?? null,
        positionRel: bytes(dto.startRel),
        endRel: bytes(dto.endRel),
        length: dto.text.length,
        textHash: hash,
        method,
        sourceUrl,
        sourceTitle,
        sourceDomain,
        confidence,
        internalRef,
        aiLinkId,
        sourceId,
      },
    });
    await this.realtime.publish(groupId, { type: 'pastes:update', data: { documentId: doc.id } });
    const [out] = await this.dtos([row]);
    return {
      recorded: true as const,
      paste: out!,
      ...(ai.matched
        ? {
            ai: { aiMessageId: ai.aiMessageId, llmTurnId: ai.llmTurnId, similarity: ai.similarity },
          }
        : {}),
    };
  }

  /** Paste sources of one document (chips). */
  async list(documentId: string, user: CollabUser) {
    await this.docs.documentAccess(documentId, user);
    const rows = await this.prisma.collabPasteProvenance.findMany({
      where: { documentId },
      orderBy: { createdAt: 'asc' },
      take: 1000,
    });
    return this.dtos(rows);
  }

  private checkSource(dto: { kind: SourceKind; url?: string; title?: string }) {
    const parsed = dto.url ? parseWebUrl(dto.url) : null;
    if (dto.url && !parsed)
      throw new BadRequestException('Please give a web address that starts with http or https.');
    if (!parsed && !dto.title?.trim())
      throw new BadRequestException('Give a web address or a short description.');
    return parsed;
  }

  /** "Add source" on a pasted block whose source was unknown (only by the person who pasted it). */
  async addSource(
    pasteId: string,
    user: CollabUser,
    dto: { kind: SourceKind; url?: string; title?: string },
  ) {
    const paste = await this.prisma.collabPasteProvenance.findUnique({ where: { id: pasteId } });
    if (!paste) throw new NotFoundException();
    await this.writable(paste.groupId, user);
    if (paste.userId !== user.id)
      throw new ForbiddenException('Only the person who pasted this can add its source.');
    const parsed = this.checkSource(dto);
    const source = await this.upsertSource(paste.groupId, user.id, {
      kind: parsed ? (dto.kind ?? 'website') : dto.kind,
      url: parsed?.url ?? null,
      domain: parsed?.domain ?? null,
      title: dto.title?.trim() || null,
      via: 'manual',
    });
    const row = await this.prisma.collabPasteProvenance.update({
      where: { id: paste.id },
      data: {
        method: 'manual',
        confidence: 1,
        sourceId: source.id,
        sourceUrl: source.url,
        sourceDomain: source.domain,
        sourceTitle: source.title ?? dto.title?.trim() ?? null,
      },
    });
    await this.realtime.publish(paste.groupId, {
      type: 'pastes:update',
      data: { documentId: paste.documentId },
    });
    const [out] = await this.dtos([row]);
    return { paste: out!, source: { id: source.id, kind: source.kind, domain: source.domain } };
  }

  /** A source added by hand in the Sources panel. */
  async createSource(
    groupId: string,
    user: CollabUser,
    dto: { kind: SourceKind; url?: string; title?: string },
  ) {
    await this.writable(groupId, user);
    const parsed = this.checkSource(dto);
    const source = await this.upsertSource(groupId, user.id, {
      kind: dto.kind,
      url: parsed?.url ?? null,
      domain: parsed?.domain ?? null,
      title: dto.title?.trim() || null,
      via: 'manual',
    });
    await this.realtime.publish(groupId, { type: 'pastes:update', data: {} });
    return {
      id: source.id,
      kind: source.kind,
      domain: source.domain,
      url: source.url,
      title: source.title,
    };
  }

  /** The Sources panel: every source of the group, grouped by website, with who used it and where. */
  async sources(groupId: string, user: CollabUser) {
    await this.docs.groupAccess(groupId, user);
    const [sources, pastes, docs] = await Promise.all([
      this.prisma.collabSource.findMany({ where: { groupId }, orderBy: { createdAt: 'asc' } }),
      this.prisma.collabPasteProvenance.findMany({
        where: { groupId },
        select: { userId: true, documentId: true, sourceId: true, method: true },
      }),
      this.prisma.collabDocument.findMany({
        where: { groupId },
        select: { id: true, title: true },
      }),
    ]);
    const nameOf = await this.names([
      ...sources.map((s) => s.addedBy),
      ...pastes.map((p) => p.userId),
    ]);
    const docTitle = new Map(docs.map((d) => [d.id, d.title]));
    const groups = new Map<string, { label: string; domain: string | null; sources: unknown[] }>();
    for (const s of sources) {
      const used = pastes.filter((p) => p.sourceId === s.id);
      const key = s.domain ?? `kind:${s.kind}`;
      const g = groups.get(key) ?? { label: s.domain ?? s.kind, domain: s.domain, sources: [] };
      g.sources.push({
        id: s.id,
        kind: s.kind,
        url: s.url,
        title: s.title,
        addedBy: nameOf.get(s.addedBy) ?? 'Member',
        addedVia: s.addedVia,
        usedBy: [...new Set(used.map((p) => nameOf.get(p.userId) ?? 'Member'))],
        usedIn: [...new Set(used.map((p) => docTitle.get(p.documentId) ?? 'Document'))],
        pasteCount: used.length,
      });
      groups.set(key, g);
    }
    const count = (m: string) => pastes.filter((p) => p.method === m).length;
    return {
      groups: [...groups.values()],
      other: { ownAi: count('own_ai'), internal: count('internal'), unknown: count('unknown') },
    };
  }

  /** Browser extension stub (Prompt 14 builds the extension): remember a copy, hash only. */
  async copyEvent(user: CollabUser, dto: { url: string; title?: string; text: string }) {
    if (user.role !== 'student') throw new ForbiddenException();
    const parsed = parseWebUrl(dto.url);
    if (!parsed) throw new BadRequestException('Not a web address.');
    const row = await this.prisma.collabCopyEvent.create({
      data: {
        userId: user.id,
        url: parsed.url,
        domain: parsed.domain,
        title: dto.title?.slice(0, 300) ?? null,
        // The copied text itself is never stored: only its normalised hash.
        textHash: matchHash(dto.text),
        length: dto.text.length,
      },
    });
    return { id: row.id };
  }
}
