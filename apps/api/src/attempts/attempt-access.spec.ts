import { NotFoundException } from '@nestjs/common';
import { AttemptsService } from './attempts.service';
import { AssessmentsService } from '../assessments/assessments.service';
import { withoutAnswerKey } from '../common/answer-key';

const question = {
  id: 'q1',
  prompt: 'Pick one',
  options: [
    { id: 'a', text: 'A', isCorrect: true },
    { id: 'b', text: 'B', isCorrect: false },
  ],
  correctOptionId: 'a',
  correctAnswer: { model: 'answer' },
  explanation: 'because',
  answerKey: { k: 1 },
  rubricJson: { r: 1 },
  gradingConfig: { g: 1 },
  course: { id: 'c1', teacherId: 'teacher-1' },
  topic: null,
};

function attempt(status: string) {
  return { id: 'at1', studentId: 'student-1', status, question, student: {}, gradingResults: [] };
}

function attemptsService(row: unknown) {
  const prisma = { attempt: { findUnique: jest.fn(async () => row) } };
  return new AttemptsService(prisma as any, {} as any, {} as any);
}

describe('withoutAnswerKey', () => {
  it('removes every answer field and isCorrect from options', () => {
    const q = withoutAnswerKey(question) as Record<string, any>;
    for (const f of [
      'correctOptionId',
      'correctAnswer',
      'explanation',
      'answerKey',
      'rubricJson',
      'gradingConfig',
    ]) {
      expect(q).not.toHaveProperty(f);
    }
    expect(q.options).toEqual([
      { id: 'a', text: 'A' },
      { id: 'b', text: 'B' },
    ]);
    expect(question.options[0]).toHaveProperty('isCorrect', true); // original untouched
  });
});

describe('AttemptsService.findOneFor (GET /attempts/:id)', () => {
  it("refuses another student's attempt with a 404", async () => {
    await expect(
      attemptsService(attempt('graded')).findOneFor('at1', { id: 'student-2', role: 'student' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuses a teacher who does not own the attempt's course", async () => {
    await expect(
      attemptsService(attempt('graded')).findOneFor('at1', { id: 'teacher-2', role: 'teacher' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives the owning student their attempt, without the answer key while in progress', async () => {
    const res: any = await attemptsService(attempt('in_progress')).findOneFor('at1', {
      id: 'student-1',
      role: 'student',
    });
    expect(res.id).toBe('at1');
    expect(res.question).not.toHaveProperty('correctOptionId');
    expect(res.question.options[0]).not.toHaveProperty('isCorrect');
  });

  it('shows the answer key to the student once graded, and to the course teacher and admin', async () => {
    const graded: any = await attemptsService(attempt('graded')).findOneFor('at1', {
      id: 'student-1',
      role: 'student',
    });
    expect(graded.question.correctOptionId).toBe('a');
    await expect(
      attemptsService(attempt('in_progress')).findOneFor('at1', {
        id: 'teacher-1',
        role: 'teacher',
      }),
    ).resolves.toHaveProperty('id', 'at1');
    await expect(
      attemptsService(attempt('in_progress')).findOneFor('at1', { id: 'x', role: 'admin' }),
    ).resolves.toHaveProperty('id', 'at1');
  });
});

describe('AssessmentsService.findOneFor (GET /assessments/:id)', () => {
  const assessment = {
    id: 'as1',
    courseId: 'c1',
    isPublished: true,
    course: { id: 'c1', title: 'Course', teacherId: 'teacher-1' },
    questions: [{ questionId: 'q1', question }],
  };
  function make(opts: { enrolled: boolean; submitted?: boolean; published?: boolean }) {
    const prisma = {
      assessment: {
        findUnique: jest.fn(async () => ({ ...assessment, isPublished: opts.published ?? true })),
      },
      enrollment: { findFirst: jest.fn(async () => (opts.enrolled ? { id: 'e1' } : null)) },
      attempt: { findFirst: jest.fn(async () => (opts.submitted ? { id: 'at1' } : null)) },
    };
    return new AssessmentsService(prisma as any);
  }
  const student = { id: 'student-1', role: 'student' };

  it('refuses a student who is not enrolled, or an unpublished assessment', async () => {
    await expect(make({ enrolled: false }).findOneFor('as1', student)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      make({ enrolled: true, published: false }).findOneFor('as1', student),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives an enrolled student the questions without answer keys before they submit', async () => {
    const res: any = await make({ enrolled: true }).findOneFor('as1', student);
    expect(res.questions[0].question).not.toHaveProperty('answerKey');
    expect(res.questions[0].question.options[0]).not.toHaveProperty('isCorrect');
  });

  it('includes the answer key after the student has submitted', async () => {
    const res: any = await make({ enrolled: true, submitted: true }).findOneFor('as1', student);
    expect(res.questions[0].question.correctOptionId).toBe('a');
  });

  it("refuses another teacher's assessment", async () => {
    await expect(
      make({ enrolled: false }).findOneFor('as1', { id: 'teacher-2', role: 'teacher' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AssessmentsService.findAvailable (GET /assessments/available)', () => {
  it('lists only published assessments from courses the student is actively enrolled in', async () => {
    const findMany = jest.fn(async () => [
      { id: 'as1', isPublished: true, questions: [{ id: 'aq1', questionId: 'q1' }] },
    ]);
    const service = new AssessmentsService({ assessment: { findMany } } as any);
    const list = await service.findAvailable('student-1');
    const where = (findMany.mock.calls[0] as any[])[0].where;
    expect(where.isPublished).toBe(true);
    expect(where.course.enrollments.some).toEqual({ studentId: 'student-1', status: 'ACTIVE' });
    expect(list[0]).toMatchObject({
      id: 'as1',
      assessmentQuestions: [{ id: 'aq1', questionId: 'q1' }],
    });
  });
});
