import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Request,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Query,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { RagService } from './rag.service';
import { LlmService } from './llm.service';
import { MalwareScanService } from './shared/malware-scan.service';
import { LlmUsageQuotaService } from './llm-usage-quota.service';

interface RequestUser {
  id: string;
  role: string;
}

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class RagController {
  private readonly logger = new Logger(RagController.name);

  constructor(
    private readonly ragService: RagService,
    private readonly llmService: LlmService,
    private readonly malwareScanService: MalwareScanService,
    private readonly usageQuota: LlmUsageQuotaService,
  ) {}

  // ─── Document Management ────────────────────────────────

  @Get('courses/:courseId/documents')
  @Roles('teacher', 'admin')
  async listDocuments(@Param('courseId') courseId: string) {
    const docs = await this.ragService.listDocuments(courseId);
    // Enrich with in-memory progress info
    return docs.map((doc: any) => {
      const prog = this.ragService.progress.get(doc.id);
      return {
        ...doc,
        processingStatus: prog?.status || null,
        processingPct: prog?.pct ?? null,
        errorMessage: prog?.error || null,
      };
    });
  }

  @Post('courses/:courseId/documents')
  @Roles('teacher', 'admin')
  // Embedding generation is one of the more expensive calls this API
  // makes — the bare global default (30/60s) is too loose for it
  // (checklist item 16).
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(FileInterceptor('file'))
  async uploadDocument(
    @Request() req: { user: RequestUser },
    @Param('courseId') courseId: string,
    @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    if (!file) throw new BadRequestException('No file provided');
    const scan = await this.malwareScanService.scanBuffer(file.buffer, file.originalname);
    if (!scan.clean) {
      throw new BadRequestException(`File rejected by malware scan: ${scan.reason}`);
    }
    return this.ragService.uploadDocument(courseId, req.user.id, {
      filename: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      buffer: file.buffer,
    });
  }

  @Delete('documents/:documentId')
  @Roles('teacher', 'admin')
  deleteDocument(@Request() req: { user: RequestUser }, @Param('documentId') documentId: string) {
    return this.ragService.deleteDocument(documentId, req.user.id);
  }

  @Post('documents/:documentId/rechunk')
  @Roles('teacher', 'admin')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  rechunkDocument(@Param('documentId') documentId: string) {
    this.logger.log(`[RAG v2] Rechunk requested for document ${documentId}`);
    // Run chunking async so the client can poll for progress
    this.ragService.chunkDocument(documentId).catch((err) => {
      this.logger.error(`[RAG v2] Rechunk failed for ${documentId}: ${err?.message}`);
      this.ragService.progress.set(documentId, {
        status: 'Failed',
        pct: 0,
        error: err?.message || 'Chunking failed',
      });
    });
    return { started: true };
  }

  // ─── RAG Query (with debug info) ───────────────────────

  @Post('courses/:courseId/rag/query')
  @Roles('teacher', 'admin')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async ragQuery(
    @Request() req: { user: RequestUser },
    @Param('courseId') courseId: string,
    @Body() body: { query: string; topK?: number; strictSource?: boolean },
  ) {
    if (!body.query?.trim()) throw new BadRequestException('Query is required');

    const topK = body.topK ?? 10;
    const strictSource = body.strictSource ?? true;

    // 1. Retrieve chunks
    const retrievalStart = Date.now();
    const retrievedChunks = await this.ragService.queryChunks(courseId, body.query, topK * 2);
    const retrievalTimeMs = Date.now() - retrievalStart;

    // 2. Final chunks (top-K after reranking)
    const finalChunks = retrievedChunks.slice(0, topK);

    // 3. Generate answer with LLM
    const generationStart = Date.now();
    const llmResult = await this.llmService.generateRagAnswer({
      courseId,
      userId: req.user.id,
      query: body.query,
      chunks: finalChunks,
      strictSource,
    });
    const generationTimeMs = Date.now() - generationStart;

    return {
      query: body.query,
      retrievedChunks: retrievedChunks.map((c) => ({
        id: c.id,
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        chunkIndex: c.chunkIndex,
        content: c.content.slice(0, 300) + (c.content.length > 300 ? '...' : ''),
        pageNumber: c.pageNumber,
        similarityScore: Math.round(c.similarityScore * 1000) / 1000,
        rerankerScore: Math.round(c.rerankerScore * 1000) / 1000,
      })),
      finalChunks: finalChunks.map((c) => ({
        id: c.id,
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        chunkIndex: c.chunkIndex,
        content: c.content,
        pageNumber: c.pageNumber,
        tokenCount: c.tokenCount,
        similarityScore: Math.round(c.similarityScore * 1000) / 1000,
        rerankerScore: Math.round(c.rerankerScore * 1000) / 1000,
      })),
      answer: llmResult.answer,
      citations: llmResult.citations,
      strictSourceValid: llmResult.strictSourceValid,
      notEnoughInfo: llmResult.notEnoughInfo,
      debugInfo: {
        totalChunksSearched: retrievedChunks.length,
        retrievalTimeMs,
        rerankTimeMs: 0,
        generationTimeMs,
        model: llmResult.model,
        promptTokens: llmResult.promptTokens,
        completionTokens: llmResult.completionTokens,
      },
    };
  }

  // ─── Content Generation (Human-in-the-Loop) ────────────

  @Post('courses/:courseId/rag/generate')
  @Roles('teacher', 'admin')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async generateContent(
    @Request() req: { user: RequestUser },
    @Param('courseId') courseId: string,
    @Body()
    body: {
      title: string;
      prompt: string;
      topK?: number;
      strictSource?: boolean;
    },
  ) {
    if (!body.prompt?.trim()) throw new BadRequestException('Prompt is required');
    if (!body.title?.trim()) throw new BadRequestException('Title is required');

    const topK = body.topK ?? 8;
    const strictSource = body.strictSource ?? true;

    // 1. Retrieve relevant chunks
    const chunks = await this.ragService.queryChunks(courseId, body.prompt, topK);

    // 2. Generate content draft with LLM
    const result = await this.llmService.generateContentDraft({
      courseId,
      userId: req.user.id,
      title: body.title,
      prompt: body.prompt,
      chunks,
      strictSource,
    });

    return result;
  }

  // ─── Draft Management ──────────────────────────────────

  @Get('courses/:courseId/drafts')
  @Roles('teacher', 'admin')
  async listDrafts(@Param('courseId') courseId: string) {
    return this.llmService.listDrafts(courseId);
  }

  @Get('drafts/:draftId')
  @Roles('teacher', 'admin')
  async getDraft(@Param('draftId') draftId: string) {
    return this.llmService.getDraft(draftId);
  }

  @Post('drafts/:draftId/approve')
  @Roles('teacher', 'admin')
  async approveDraft(
    @Request() req: { user: RequestUser },
    @Param('draftId') draftId: string,
    @Body() body: { contentMdx?: string },
  ) {
    return this.llmService.approveDraft(draftId, req.user.id, body.contentMdx);
  }

  @Post('drafts/:draftId/reject')
  @Roles('teacher', 'admin')
  async rejectDraft(@Request() req: { user: RequestUser }, @Param('draftId') draftId: string) {
    return this.llmService.rejectDraft(draftId, req.user.id);
  }

  // ─── Audit Logs ────────────────────────────────────────

  @Get('courses/:courseId/llm-logs')
  @Roles('teacher', 'admin')
  async getLlmLogs(@Param('courseId') courseId: string, @Query('limit') limit?: string) {
    return this.llmService.getAuditLogs(courseId, parseInt(limit || '50', 10));
  }

  // ─── LLM Settings (API Key Management) ────────────────

  @Get('llm-settings')
  @Roles('teacher', 'admin')
  async getLlmSettings(@Request() req: { user: RequestUser }) {
    return this.llmService.getUserLlmSettings(req.user.id);
  }

  @Post('llm-settings')
  @Roles('teacher', 'admin')
  async saveLlmSettings(
    @Request() req: { user: RequestUser },
    @Body() body: { provider: string; apiKey: string; model?: string; embeddingModel?: string },
  ) {
    if (!body.provider?.trim()) throw new BadRequestException('Provider is required');
    // Bedrock uses one server-wide credential (AWS_BEARER_TOKEN) — no
    // per-teacher key to type in.
    if (body.provider !== 'bedrock' && !body.apiKey?.trim()) {
      throw new BadRequestException('API key is required');
    }
    return this.llmService.saveApiKey(
      req.user.id,
      body.provider,
      body.apiKey,
      body.model,
      body.embeddingModel,
    );
  }

  @Delete('llm-settings')
  @Roles('teacher', 'admin')
  async removeLlmSettings(@Request() req: { user: RequestUser }) {
    return this.llmService.removeApiKey(req.user.id);
  }

  // ─── Daily AI spending limit (teacher-set) ─────────────
  //
  // The teacher's own limit for AI calls billed to their key or account
  // (their students' AI use included). The server-wide
  // LLM_DAILY_COST_CAP_USD, when set, stays the ceiling.

  @Get('llm-settings/daily-cap')
  @Roles('teacher', 'admin')
  async getDailyCap(@Request() req: { user: RequestUser }) {
    return this.usageQuota.status(req.user.id);
  }

  @Put('llm-settings/daily-cap')
  @Roles('teacher', 'admin')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async setDailyCap(
    @Request() req: { user: RequestUser },
    @Body() body: { dailyCapUsd?: number | null },
  ) {
    const raw = body?.dailyCapUsd;
    if (raw === null || raw === undefined) {
      await this.usageQuota.setTeacherCapUsd(req.user.id, null);
    } else {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0.5 || raw > 10_000) {
        throw new BadRequestException(
          'Enter a daily limit between $0.50 and $10,000, or leave it empty for none.',
        );
      }
      await this.usageQuota.setTeacherCapUsd(req.user.id, Math.round(raw * 100) / 100);
    }
    return this.usageQuota.status(req.user.id);
  }

  // ─── Cohere Rerank Key (Stage 04 — separate vendor) ────────
  //
  // A separate POST/DELETE pair (vs reusing /llm-settings) because
  // the Cohere key is independent from the chat LLM key. A teacher
  // can keep their chat key on OpenAI and opt-in to Cohere reranking
  // without re-saving everything; they can also revoke Cohere
  // without affecting chat. GET status lives on /llm-settings.

  @Post('llm-settings/cohere')
  @Roles('teacher', 'admin')
  async saveCohereKey(@Request() req: { user: RequestUser }, @Body() body: { apiKey: string }) {
    if (!body.apiKey?.trim()) throw new BadRequestException('Cohere API key is required');
    return this.llmService.saveCohereApiKey(req.user.id, body.apiKey);
  }

  @Delete('llm-settings/cohere')
  @Roles('teacher', 'admin')
  async removeCohereKey(@Request() req: { user: RequestUser }) {
    return this.llmService.removeCohereApiKey(req.user.id);
  }
}
