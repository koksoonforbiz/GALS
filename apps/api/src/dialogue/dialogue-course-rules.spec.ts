/**
 * Dialogue course rules (2026-12-15):
 *  - Learn activity records close as COMPLETED / ABANDONED (Past Sessions);
 *  - course settings are enforced on the server (Studio tools, Learn
 *    activities); the file-type check lives in the upload controller;
 *  - import copies documents instead of moving them, and a shared file
 *    survives deleting one of its copies;
 *  - a Learn activity's no-selection fallback reads only the current
 *    session's sources.
 */
import { ForbiddenException } from '@nestjs/common';
import { DialogueService } from './dialogue.service';
import { StudioService } from './studio.service';
import { StudentRagService } from '../student-rag/student-rag.service';
import { LearningInterventionsService } from '../learning-interventions/learning-interventions.service';

const stub = {} as never;

function dialogueService(prisma: unknown) {
  return new DialogueService(prisma as never, stub, stub, stub, stub, stub, stub, stub, stub);
}

function studentRagService(prisma: unknown, blobService: unknown = { delete: jest.fn() }) {
  return new StudentRagService(
    prisma as never,
    blobService as never,
    stub,
    stub,
    stub,
    stub,
    stub,
    stub,
    stub,
    stub,
    stub,
  );
}

const ownSession = { id: 's1', studentId: 'u1', courseId: 'c1', _count: {} };

describe('DialogueService.finishIntervention', () => {
  it('closes only an IN_PROGRESS record of this student and session', async () => {
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const findFirst = jest.fn(async () => ({ id: 'i1', status: 'COMPLETED' }));
    const prisma = {
      dialogueSession: { findUnique: jest.fn(async () => ownSession) },
      learningIntervention: { updateMany, findFirst },
    };
    const out = await dialogueService(prisma).finishIntervention('s1', 'u1', 'i1', 'COMPLETED');
    const arg = (updateMany.mock.calls[0] as any[])[0];
    expect(arg.where).toEqual({
      id: 'i1',
      userId: 'u1',
      dialogueSessionId: 's1',
      status: 'IN_PROGRESS',
    });
    expect(arg.data.status).toBe('COMPLETED');
    expect(arg.data.completedAt).toBeInstanceOf(Date);
    expect(out).toEqual({ id: 'i1', status: 'COMPLETED' });
  });

  it("refuses another student's session", async () => {
    const prisma = {
      dialogueSession: { findUnique: jest.fn(async () => ({ ...ownSession, studentId: 'u2' })) },
    };
    await expect(
      dialogueService(prisma).finishIntervention('s1', 'u1', 'i1', 'ABANDONED'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('DialogueService.assertInterventionEnabled', () => {
  const prisma = (enabledInterventions: string[]) => ({
    course: { findUnique: jest.fn(async () => ({ dblSettings: { enabledInterventions } })) },
  });

  it('refuses an activity the teacher turned off', async () => {
    await expect(
      dialogueService(prisma(['PRACTICE_TESTING'])).assertInterventionEnabled(
        'c1',
        'STEPWISE_LEARNING',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows an enabled activity', async () => {
    await expect(
      dialogueService(prisma(['STEPWISE_LEARNING'])).assertInterventionEnabled(
        'c1',
        'STEPWISE_LEARNING',
      ),
    ).resolves.toBeUndefined();
  });
});

describe('StudioService.generate', () => {
  it('refuses a Studio tool the course has not enabled, before any work', async () => {
    const sessionLookup = jest.fn();
    const prisma = {
      course: { findUnique: jest.fn(async () => ({ dblSettings: {} })) }, // defaults: no MIND_MAP
      dialogueSession: { findUnique: sessionLookup },
    };
    const service = new StudioService(prisma as never, stub);
    await expect(
      service.generate('u1', 'c1', { type: 'MIND_MAP', sessionId: 's1', sourceIds: [] } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sessionLookup).not.toHaveBeenCalled();
  });
});

describe('StudentRagService.importDocumentsToSession', () => {
  const doc = {
    id: 'd1',
    enrollmentId: 'e1',
    studentId: 'u1',
    courseId: 'c1',
    sessionId: 'old',
    fileName: 'a.pdf',
    originalName: 'a.pdf',
    mimeType: 'application/pdf',
    fileSize: 10,
    blobKey: 'student-docs/a.pdf',
    fileType: 'PDF',
    processingStatus: 'COMPLETED',
    processingError: null,
    embeddingModel: 'm',
    embeddingDimensions: 3,
    embeddingVersion: 'v',
    needsReembed: false,
    autoGuide: {
      summary: 'sum',
      tableOfContents: [],
      suggestedQuestions: ['q'],
      keyTopics: ['t'],
    },
    chunks: [
      {
        studentId: 'u1',
        courseId: 'c1',
        content: 'text',
        embedding: [0.1, 0.2, 0.3],
        embeddingModel: 'm',
        embeddingDimensions: 3,
        embeddingVersion: 'v',
        contextualText: null,
        chunkKind: 'text',
        imageObjectKey: null,
        caption: null,
        chunkIndex: 0,
        pageNumber: 1,
        metadata: null,
      },
    ],
  };

  function prismaFor(session: unknown) {
    const tx = {
      studentSourceDocument: { create: jest.fn(async () => ({ id: 'copy1' })) },
      studentRagChunk: { createMany: jest.fn(async () => ({ count: 1 })) },
      studentSourceGuide: { create: jest.fn(async () => ({})) },
    };
    const prisma = {
      dialogueSession: { findUnique: jest.fn(async () => session) },
      studentSourceDocument: {
        findMany: jest.fn(async () => [doc]),
        updateMany: jest.fn(),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    return { prisma, tx };
  }

  it('copies the document, its chunks and guide into the session; the original stays', async () => {
    const { prisma, tx } = prismaFor({ studentId: 'u1', courseId: 'c1' });
    const out = await studentRagService(prisma).importDocumentsToSession(['d1'], 'new', 'u1');
    expect(out).toEqual({ imported: 1 });
    expect(prisma.studentSourceDocument.updateMany).not.toHaveBeenCalled();
    const created = (tx.studentSourceDocument.create.mock.calls[0] as any[])[0].data;
    expect(created).toMatchObject({ sessionId: 'new', blobKey: doc.blobKey, isActive: true });
    const chunks = (tx.studentRagChunk.createMany.mock.calls[0] as any[])[0].data;
    expect(chunks[0]).toMatchObject({ documentId: 'copy1', embedding: [0.1, 0.2, 0.3] });
    const guide = (tx.studentSourceGuide.create.mock.calls[0] as any[])[0].data;
    expect(guide).toMatchObject({ documentId: 'copy1', summary: 'sum' });
  });

  it("refuses to import into another student's session", async () => {
    const { prisma } = prismaFor({ studentId: 'u2', courseId: 'c1' });
    await expect(
      studentRagService(prisma).importDocumentsToSession(['d1'], 'new', 'u1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('StudentRagService.deleteDocument', () => {
  it('keeps the stored file while an imported copy still uses it', async () => {
    const blob = { delete: jest.fn(async () => undefined) };
    const prisma = {
      studentSourceDocument: {
        findUnique: jest.fn(async () => ({ id: 'd1', studentId: 'u1', blobKey: 'k' })),
        findFirst: jest.fn(async () => ({ id: 'copy1' })),
        delete: jest.fn(async () => ({})),
      },
      studentRagChunk: { findMany: jest.fn(async () => []) },
    };
    await studentRagService(prisma, blob).deleteDocument('d1', 'u1');
    expect(blob.delete).not.toHaveBeenCalled();
    expect(prisma.studentSourceDocument.delete).toHaveBeenCalled();
  });
});

describe('LearningInterventionsService student-source fallback', () => {
  it("reads only the current dialogue session's sources when one is given", async () => {
    const findMany = jest.fn(async () => []);
    const service = new LearningInterventionsService(
      { studentSourceDocument: { findMany } } as never,
      stub,
      stub,
      stub,
      stub,
      stub,
      stub,
      stub,
      stub,
    );
    await (service as any).queryStudentRagRawChunks('u1', 'c1', 'q', 's1');
    expect((findMany.mock.calls[0] as any[])[0].where).toEqual({
      studentId: 'u1',
      courseId: 'c1',
      isActive: true,
      sessionId: 's1',
    });
    await (service as any).queryStudentRagRawChunks('u1', 'c1', 'q');
    expect((findMany.mock.calls[1] as any[])[0].where).toEqual({
      studentId: 'u1',
      courseId: 'c1',
      isActive: true,
    });
  });
});
