import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { PrismaService } from '../prisma';
import { BlobService } from '../blob/blob.service';
import { LlmService } from '../rag/llm.service';
import {
  buildCitationLabel,
  buildGroundedMessages,
  type GroundedContextChunk,
} from '../rag/shared/grounded-prompt';
import { CollabDocsService, type CollabUser } from './collab-docs.service';
import { CollabPreviewService } from './collab-preview.service';
import { fragmentToJson, nodeToText } from './doc-export';
import { bestPasteMatch } from './ai-match';
import { fileExtension } from './collab-files';

const HISTORY_TURNS = 10;
const BRIEF_CHARS = 6_000;
const DOC_CHARS = 12_000;
const RESOURCE_CHARS = 8_000;
const MAX_RESOURCES = 5;
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Persona of the private assistant; the shared grounding contract follows it. */
export const COLLAB_ASSISTANT_PERSONA = [
  'You are a private AI assistant for one student who is working on a group project in a university course.',
  'Only this student sees this conversation; their teammates do not.',
  "Help them understand the project brief, the resources and their group's document: explain ideas, check reasoning, give feedback and suggest next steps.",
  'Keep answers short and clear. When you comment on the document, point to the part you mean.',
].join(' ');

interface Source {
  label: string;
  kind: 'brief' | 'document' | 'resource';
  id: string;
  text: string;
}

/** Start of today in Singapore time, for the daily cap. */
export function startOfDaySgt(now = new Date()): Date {
  const local = now.getTime() + SGT_OFFSET_MS;
  return new Date(local - (local % 86_400_000) - SGT_OFFSET_MS);
}

function htmlToText(html: string): string {
  return html
    .replace(/<\/(p|h[1-6]|li|div|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n(cut here: the rest is not shown)` : text;
}

/**
 * The student's private AI assistant (Prompt 7, DESIGN.md section 2 and D16).
 *  - Reuses LlmService.callLlmStructured (registry model, the course
 *    teacher's key, the existing per-key quota and usage log) and the shared
 *    grounding contract with citations.
 *  - Grounding: the project brief, the document open in the editor (read
 *    only, from the saved state) and resources the student has opened.
 *  - Private: a conversation belongs to one student; teammates are refused
 *    on every route; staff read it on the staff door only.
 *  - Per-course daily cap per student (collab_course_config.ai_daily_cap).
 *  - Provenance: insert, share and paste-match links (collab_ai_link).
 */
@Injectable()
export class CollabAiService {
  private readonly logger = new Logger(CollabAiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly blob: BlobService,
    private readonly llm: LlmService,
    private readonly docs: CollabDocsService,
    private readonly previews: CollabPreviewService,
  ) {}

  private async studentGroup(groupId: string, user: CollabUser) {
    const a = await this.docs.groupAccess(groupId, user);
    if (a.access !== 'write' || user.role !== 'student') {
      throw new ForbiddenException('The AI assistant is for students of the group.');
    }
    return a;
  }

  private async conversation(groupId: string, courseId: string, userId: string) {
    return this.prisma.collabAiConversation.upsert({
      where: { userId_groupId: { userId, groupId } },
      create: { userId, groupId, courseId },
      update: {},
    });
  }

  private async cap(courseId: string, userId: string) {
    const config = await this.prisma.collabCourseConfig.findUnique({ where: { courseId } });
    const usedToday = await this.prisma.collabAiMessage.count({
      where: {
        role: 'user',
        createdAt: { gte: startOfDaySgt() },
        conversation: { userId, courseId },
      },
    });
    return { limit: config?.aiDailyCap ?? null, usedToday };
  }

  private dto(m: {
    id: string;
    role: string;
    content: string;
    citations: unknown;
    llmTurnId: string | null;
    documentId: string | null;
    resourceIds: string[];
    createdAt: Date;
  }) {
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      citations: (m.citations as Array<{ label: string; kind: string }> | null) ?? [],
      llmTurnId: m.llmTurnId,
      documentId: m.documentId,
      resourceIds: m.resourceIds,
      createdAt: m.createdAt,
    };
  }

  /** The student's own conversation in this group, and today's cap. */
  async list(groupId: string, user: CollabUser) {
    const { courseId } = await this.studentGroup(groupId, user);
    const conv = await this.prisma.collabAiConversation.findUnique({
      where: { userId_groupId: { userId: user.id, groupId } },
      include: { messages: { orderBy: { createdAt: 'asc' }, take: 500 } },
    });
    return {
      messages: (conv?.messages ?? []).map((m) => this.dto(m)),
      cap: await this.cap(courseId, user.id),
    };
  }

  private async documentText(groupId: string, documentId: string): Promise<Source | null> {
    const doc = await this.prisma.collabDocument.findUnique({ where: { id: documentId } });
    if (!doc || doc.groupId !== groupId || doc.archivedAt) {
      throw new BadRequestException('That document is not part of your group.');
    }
    const { state } = await this.docs.currentState(documentId);
    const ydoc = new Y.Doc();
    if (state) Y.applyUpdate(ydoc, new Uint8Array(Buffer.from(state, 'base64')));
    const text = nodeToText(fragmentToJson(ydoc.getXmlFragment('default'))).trim();
    return {
      label: `Document: ${doc.title}`,
      kind: 'document',
      id: doc.id,
      text: text || '(the document is empty)',
    };
  }

  private async resourceText(
    projectId: string,
    resourceId: string,
    user: CollabUser,
  ): Promise<Source | null> {
    const r = await this.prisma.collabResource.findUnique({ where: { id: resourceId } });
    if (!r || r.projectId !== projectId || r.archivedAt) return null;
    const label = `Resource: ${r.title}`;
    if (r.kind === 'link')
      return { label, kind: 'resource', id: r.id, text: `A web link: ${r.url ?? ''}` };
    if (!r.objectKey) return null;
    if ((r.sizeBytes ?? 0) > MAX_RESOURCE_BYTES) {
      return {
        label,
        kind: 'resource',
        id: r.id,
        text: '(this file is too large for the assistant to read)',
      };
    }
    const ext = fileExtension(r.objectKey);
    try {
      if (ext === 'xlsx' || ext === 'xls') {
        const p = await this.previews.preview(r.id, user);
        const rows = [p.columns, ...p.rows].map((row) => row.join(',')).join('\n');
        return {
          label,
          kind: 'resource',
          id: r.id,
          text: `${rows}${p.truncated ? `\n(first ${p.rows.length} of ${p.totalRows} rows)` : ''}`,
        };
      }
      const { body } = await this.blob.get(r.objectKey);
      if (['csv', 'txt', 'md'].includes(ext))
        return { label, kind: 'resource', id: r.id, text: body.toString('utf8') };
      if (ext === 'pdf') {
        const { PDFParse } = await import('pdf-parse');
        const parser = new PDFParse({ data: new Uint8Array(body) });
        try {
          return { label, kind: 'resource', id: r.id, text: (await parser.getText()).text };
        } finally {
          await parser.destroy().catch(() => undefined);
        }
      }
      if (ext === 'docx') {
        const mammoth = await import('mammoth');
        return {
          label,
          kind: 'resource',
          id: r.id,
          text: (await mammoth.extractRawText({ buffer: body })).value,
        };
      }
    } catch (err) {
      this.logger.warn(
        `collab assistant: could not read resource ${r.id}: ${(err as Error).message}`,
      );
    }
    return {
      label,
      kind: 'resource',
      id: r.id,
      text: '(the assistant cannot read this file type)',
    };
  }

  async ask(
    groupId: string,
    user: CollabUser,
    dto: { question: string; documentId?: string; resourceIds?: string[]; sessionId?: string },
  ) {
    const { courseId } = await this.studentGroup(groupId, user);
    const cap = await this.cap(courseId, user.id);
    if (cap.limit !== null && cap.usedToday >= cap.limit) {
      throw new HttpException(
        `You have used all ${cap.limit} AI questions for today. You can ask again tomorrow.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const group = await this.prisma.collabGroup.findUniqueOrThrow({
      where: { id: groupId },
      include: { project: true },
    });
    const course = await this.prisma.course.findUniqueOrThrow({
      where: { id: courseId },
      select: { teacherId: true },
    });
    // Local development only: answer with a fixed reply, no model and no cost.
    const stub =
      process.env.COLLAB_AI_LOCAL_STUB === 'true' && process.env.NODE_ENV !== 'production';
    if (!stub && !(await this.llm.hasApiKey(course.teacherId))) {
      throw new BadRequestException(
        'The AI assistant is not set up for this course yet. Please tell your teacher.',
      );
    }

    // Sources: brief, open document, opened resources.
    const sources: Source[] = [];
    if (group.project.briefHtml) {
      sources.push({
        label: 'Project brief',
        kind: 'brief',
        id: group.project.id,
        text: clip(htmlToText(group.project.briefHtml), BRIEF_CHARS),
      });
    }
    if (dto.documentId) {
      const d = await this.documentText(groupId, dto.documentId);
      if (d) sources.push({ ...d, text: clip(d.text, DOC_CHARS) });
    }
    const resourceIds = [...new Set(dto.resourceIds ?? [])].slice(0, MAX_RESOURCES);
    const usedResources: string[] = [];
    for (const id of resourceIds) {
      const s = await this.resourceText(group.project.id, id, user);
      if (s) {
        sources.push({ ...s, text: clip(s.text, RESOURCE_CHARS) });
        usedResources.push(id);
      }
    }
    const chunks: GroundedContextChunk[] = sources.map((s, i) => ({
      id: `${s.kind}:${s.id}`,
      text: s.text,
      citationLabel: buildCitationLabel({
        index: i + 1,
        modality: 'text',
        filename: s.label,
        pageNumber: null,
      }),
    }));

    const conv = await this.conversation(groupId, courseId, user.id);
    const history = (
      await this.prisma.collabAiMessage.findMany({
        where: { conversationId: conv.id },
        orderBy: { createdAt: 'desc' },
        take: HISTORY_TURNS,
      })
    )
      .reverse()
      .map((m) => ({
        role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: m.content,
      }));

    // The question is stored first, so a failed call is still on record.
    const question = await this.prisma.collabAiMessage.create({
      data: {
        conversationId: conv.id,
        role: 'user',
        content: dto.question,
        documentId: dto.documentId ?? null,
        resourceIds: usedResources,
      },
    });

    const { systemPrompt, messages } = buildGroundedMessages({
      systemPersona: COLLAB_ASSISTANT_PERSONA,
      contextChunks: chunks,
      images: [],
      history,
      question: dto.question,
    });
    const started = Date.now();
    let result: Awaited<ReturnType<LlmService['callLlmStructured']>>;
    try {
      result = stub
        ? {
            content: `This is a local test reply; no AI model was called. You asked: "${dto.question.slice(0, 200)}". Sources available: ${chunks.map((c) => `[${c.citationLabel}]`).join(', ') || 'none'}.`,
            promptTokens: 0,
            completionTokens: 0,
            model: 'local-stub',
            provider: 'local-stub',
          }
        : await this.llm.callLlmStructured(
            course.teacherId,
            { systemPrompt, messages, maxTokens: 1500, temperature: 0.3 },
            { feature: 'collab_assistant', courseId, triggeredByUserId: user.id },
          );
    } catch (err) {
      if (err instanceof HttpException) throw err; // quota and other clear refusals
      this.logger.warn(`collab assistant call failed: ${(err as Error).message}`);
      throw new BadGatewayException(
        'The AI assistant could not answer just now. Please try again.',
      );
    }
    const latencyMs = Date.now() - started;
    const turnId = randomUUID();
    const reply = await this.prisma.collabAiMessage.create({
      data: {
        conversationId: conv.id,
        role: 'assistant',
        content: result.content,
        citations: sources.map((s, i) => ({
          label: chunks[i]!.citationLabel,
          kind: s.kind,
          id: s.id,
        })),
        llmTurnId: turnId,
        documentId: dto.documentId ?? null,
        resourceIds: usedResources,
        model: result.model,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        latencyMs,
      },
    });
    // The shared turn ledger (llm_turns), like the lesson assistant.
    await this.prisma.llmTurn
      .create({
        data: {
          id: turnId,
          sessionId: dto.sessionId ?? null,
          userId: user.id,
          courseId,
          channel: 'collab_assistant',
          requestMessageId: question.id,
          selectionSource: 'none',
          selectionLen: 0,
          contextSource: sources.length ? 'collab' : 'none',
          attemptBefore: false,
          followUp: history.length > 0,
          model: result.model,
          latencyMs,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          responseRole: 'assistant',
        },
      })
      .catch((err: Error) => this.logger.warn(`llm_turns record failed: ${err.message}`));
    return {
      question: this.dto(question),
      reply: this.dto(reply),
      cap: { limit: cap.limit, usedToday: cap.usedToday + 1 },
    };
  }

  private async ownReply(aiMessageId: string, user: CollabUser) {
    const m = await this.prisma.collabAiMessage.findUnique({
      where: { id: aiMessageId },
      include: { conversation: true },
    });
    // Someone else's reply looks the same as a missing one: no hint it exists.
    if (!m || m.role !== 'assistant' || m.conversation.userId !== user.id)
      throw new NotFoundException();
    await this.studentGroup(m.conversation.groupId, user);
    return m;
  }

  /** Insert into a document or share to the chat: record where the AI text went. */
  async link(
    user: CollabUser,
    dto: {
      aiMessageId: string;
      method: 'insert' | 'share';
      documentId?: string;
      positionRel?: string;
      chatMessageId?: string;
    },
  ) {
    const m = await this.ownReply(dto.aiMessageId, user);
    const groupId = m.conversation.groupId;
    if (dto.method === 'insert') {
      const doc = dto.documentId
        ? await this.prisma.collabDocument.findUnique({ where: { id: dto.documentId } })
        : null;
      if (!doc || doc.groupId !== groupId) throw new BadRequestException('Unknown document.');
    } else {
      const msg = dto.chatMessageId
        ? await this.prisma.collabChatMessage.findUnique({ where: { id: dto.chatMessageId } })
        : null;
      if (!msg || msg.groupId !== groupId || msg.userId !== user.id) {
        throw new BadRequestException('Unknown chat message.');
      }
    }
    const link = await this.prisma.collabAiLink.create({
      data: {
        userId: user.id,
        aiMessageId: m.id,
        llmTurnId: m.llmTurnId!,
        target: dto.method === 'insert' ? 'document' : 'chat',
        documentId: dto.method === 'insert' ? dto.documentId! : null,
        positionRel: dto.positionRel
          ? new Uint8Array(Buffer.from(dto.positionRel, 'base64'))
          : null,
        chatMessageId: dto.method === 'share' ? dto.chatMessageId! : null,
        method: dto.method,
      },
    });
    return { id: link.id, method: link.method };
  }

  /** Pasted text that matches one of the student's own AI replies becomes a link ("paste match"). */
  async pasteMatch(
    groupId: string,
    user: CollabUser,
    dto: { documentId: string; text: string; positionRel?: string },
  ) {
    await this.studentGroup(groupId, user);
    const doc = await this.prisma.collabDocument.findUnique({ where: { id: dto.documentId } });
    if (!doc || doc.groupId !== groupId) throw new BadRequestException('Unknown document.');
    const replies = await this.prisma.collabAiMessage.findMany({
      where: { role: 'assistant', conversation: { userId: user.id, groupId } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const best = bestPasteMatch(dto.text, replies);
    if (!best) return { matched: false as const };
    const link = await this.prisma.collabAiLink.create({
      data: {
        userId: user.id,
        aiMessageId: best.reply.id,
        llmTurnId: best.reply.llmTurnId!,
        target: 'document',
        documentId: doc.id,
        positionRel: dto.positionRel
          ? new Uint8Array(Buffer.from(dto.positionRel, 'base64'))
          : null,
        method: 'paste_match',
        similarity: best.similarity,
      },
    });
    return {
      matched: true as const,
      linkId: link.id,
      aiMessageId: best.reply.id,
      llmTurnId: best.reply.llmTurnId,
      similarity: Math.round(best.similarity * 1000) / 1000,
    };
  }

  /** Staff door only: every member's conversation in the group. */
  async staffConversations(groupId: string) {
    const convs = await this.prisma.collabAiConversation.findMany({
      where: { groupId },
      include: { messages: { orderBy: { createdAt: 'asc' }, take: 500 } },
    });
    const users = await this.prisma.user.findMany({
      where: { id: { in: convs.map((c) => c.userId) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return convs.map((c) => ({
      userId: c.userId,
      name: nameOf.get(c.userId) ?? 'Member',
      messages: c.messages.map((m) => this.dto(m)),
    }));
  }

  /** Staff: the per-student daily cap for the course (null = no extra cap). */
  async setDailyCap(courseId: string, aiDailyCap: number | null) {
    const row = await this.prisma.collabCourseConfig.update({
      where: { courseId },
      data: { aiDailyCap },
    });
    return { aiDailyCap: row.aiDailyCap };
  }
}
