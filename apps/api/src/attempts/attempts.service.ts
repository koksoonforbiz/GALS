import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma';
import { EventBusService } from '../event-bus';
import { ActivityLogService, ActivityAction } from '../activity-log';
import { EventTopics } from '@ats/shared';
import { withoutAnswerKey } from '../common/answer-key';
import type {
  CreateAttempt,
  SubmitAttempt,
  ManualGrade,
  GradeSubmissionPayload,
  GradeCompletedPayload,
} from '@ats/shared';

interface MCQOption {
  id: string;
  text: string;
  isCorrect: boolean;
}

@Injectable()
export class AttemptsService {
  private readonly logger = new Logger(AttemptsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventBus: EventBusService,
    private readonly activityLogService: ActivityLogService,
  ) {}

  async create(studentId: string, dto: CreateAttempt, sessionId?: string) {
    // If a specific questionId is given, use it directly (even when assessmentId is also present)
    // If only assessmentId is provided, derive the first question from the assessment
    if (dto.assessmentId && !dto.questionId) {
      const assessmentQuestion = await this.prisma.assessmentQuestion.findFirst({
        where: { assessmentId: dto.assessmentId },
        orderBy: { orderIndex: 'asc' },
        include: {
          question: true,
          assessment: true,
        },
      });

      if (!assessmentQuestion) {
        throw new NotFoundException('Assessment has no questions');
      }

      // Verify student is enrolled in the course
      const enrollment = await this.prisma.enrollment.findUnique({
        where: {
          studentId_courseId: {
            studentId,
            courseId: assessmentQuestion.assessment.courseId,
          },
        },
      });

      if (enrollment?.status !== 'ACTIVE' || !assessmentQuestion.assessment.isPublished) {
        throw new ForbiddenException('You must be enrolled in the course to start an attempt');
      }

      const attempt = await this.prisma.attempt.create({
        data: {
          studentId,
          questionId: assessmentQuestion.questionId,
          assessmentId: dto.assessmentId,
          status: 'in_progress',
        },
        include: {
          question: true,
        },
      });

      if (sessionId) {
        void this.activityLogService.record({
          sessionId,
          userId: studentId,
          action: ActivityAction.ASSESSMENT_STARTED,
          assessmentId: attempt.assessmentId ?? undefined,
          attemptId: attempt.id,
          courseId: assessmentQuestion.assessment.courseId,
          metadata: { summary: `Started assessment: ${attempt.assessmentId}` },
        });
      }

      // In progress: the student gets the question without its answer key.
      return { ...attempt, question: withoutAnswerKey(attempt.question) };
    }

    // If questionId is provided directly
    if (dto.questionId) {
      const question = await this.prisma.question.findUnique({
        where: { id: dto.questionId },
        include: {
          topic: { include: { course: true } },
          course: true,
        },
      });

      if (!question) {
        throw new NotFoundException(`Question ${dto.questionId} not found`);
      }

      // Determine courseId from question's course or topic's course. A
      // question with no course belongs to no one's class: refused.
      const courseId = question.courseId || question.topic?.course?.id;
      if (!courseId) {
        throw new ForbiddenException('You must be enrolled in the course to start an attempt');
      }
      const enrollment = await this.prisma.enrollment.findUnique({
        where: {
          studentId_courseId: { studentId, courseId },
        },
      });
      if (enrollment?.status !== 'ACTIVE') {
        throw new ForbiddenException('You must be enrolled in the course to start an attempt');
      }
      // A named assessment must be published and contain this question.
      if (dto.assessmentId) {
        const inAssessment = await this.prisma.assessmentQuestion.findFirst({
          where: {
            assessmentId: dto.assessmentId,
            questionId: dto.questionId,
            assessment: { isPublished: true, courseId },
          },
          select: { id: true },
        });
        if (!inAssessment) {
          throw new ForbiddenException('This question is not part of that assessment');
        }
      }

      const attempt = await this.prisma.attempt.create({
        data: {
          studentId,
          questionId: dto.questionId,
          assessmentId: dto.assessmentId ?? undefined,
          status: 'in_progress',
        },
        include: {
          question: true,
        },
      });

      if (sessionId) {
        void this.activityLogService.record({
          sessionId,
          userId: studentId,
          action: ActivityAction.ASSESSMENT_STARTED,
          assessmentId: dto.assessmentId ?? undefined,
          attemptId: attempt.id,
          courseId: courseId ?? undefined,
          metadata: { summary: `Started attempt on question: ${dto.questionId}` },
        });
      }

      // In progress: the student gets the question without its answer key.
      return { ...attempt, question: withoutAnswerKey(attempt.question) };
    }

    throw new BadRequestException('Either assessmentId or questionId must be provided');
  }

  async findAll() {
    return this.prisma.attempt.findMany({
      include: {
        question: true,
        student: { select: { id: true, name: true, email: true } },
        gradingResults: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findByStudent(studentId: string) {
    return this.prisma.attempt.findMany({
      where: { studentId },
      include: {
        question: {
          include: {
            topic: {
              include: {
                course: { select: { id: true, title: true } },
              },
            },
          },
        },
        gradingResults: {
          include: {
            grader: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * GET /attempts/:id for a signed-in user. A student sees only their own
   * attempt, and no answer key while it is still in progress; a teacher only
   * attempts in their own courses; an admin any. Anything else is a 404, so
   * the response does not confirm that the id exists.
   */
  async findOneFor(id: string, user: { id: string; role: string }) {
    const attempt = await this.findOne(id).catch(() => null);
    const allowed =
      attempt !== null &&
      (user.role === 'admin' ||
        (user.role === 'student' && attempt.studentId === user.id) ||
        (user.role === 'teacher' &&
          (attempt.question.course?.teacherId ?? attempt.question.topic?.course?.teacherId) ===
            user.id));
    if (!attempt || !allowed) {
      throw new NotFoundException(`Attempt ${id} not found`);
    }
    if (user.role === 'student' && attempt.status === 'in_progress') {
      return { ...attempt, question: withoutAnswerKey(attempt.question) };
    }
    return attempt;
  }

  async findOne(id: string) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id },
      include: {
        question: {
          include: {
            course: { select: { id: true, teacherId: true } },
            topic: {
              include: {
                course: { select: { id: true, title: true, teacherId: true } },
              },
            },
          },
        },
        gradingResults: {
          include: {
            grader: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        student: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    if (!attempt) {
      throw new NotFoundException(`Attempt ${id} not found`);
    }

    return attempt;
  }

  async update(
    id: string,
    studentId: string,
    dto: {
      textResponse?: string | null;
      selectedOptionIds?: string[] | null;
    },
  ) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id },
    });

    if (!attempt) {
      throw new NotFoundException(`Attempt ${id} not found`);
    }

    if (attempt.studentId !== studentId) {
      throw new ForbiddenException('You can only update your own attempts');
    }

    if (attempt.status !== 'in_progress') {
      throw new BadRequestException('Can only update in-progress attempts');
    }

    const data: Prisma.AttemptUpdateInput = {};
    if (dto.textResponse !== undefined) data.textResponse = dto.textResponse;
    if (dto.selectedOptionIds !== undefined) {
      data.selectedOptionIds = dto.selectedOptionIds as unknown as Prisma.InputJsonValue;
    }

    return this.prisma.attempt.update({
      where: { id },
      data,
    });
  }

  async submit(id: string, studentId: string, dto: SubmitAttempt, sessionId?: string) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id },
      include: { question: true },
    });

    if (!attempt) {
      throw new NotFoundException(`Attempt ${id} not found`);
    }

    if (attempt.studentId !== studentId) {
      throw new ForbiddenException('You can only submit your own attempts');
    }

    if (attempt.status !== 'in_progress') {
      throw new BadRequestException(
        `Attempt has already been submitted (status: ${attempt.status})`,
      );
    }

    const data: Prisma.AttemptUpdateInput = {
      status: 'submitted',
      textResponse: dto.textResponse ?? attempt.textResponse,
      submittedAt: new Date(),
    };
    if (dto.selectedOptionIds) {
      data.selectedOptionIds = dto.selectedOptionIds as unknown as Prisma.InputJsonValue;
    }

    const updated = await this.prisma.attempt.update({
      where: { id },
      data,
    });

    if (sessionId) {
      void this.activityLogService.record({
        sessionId,
        userId: studentId,
        action: ActivityAction.ASSESSMENT_SUBMITTED,
        assessmentId: attempt.assessmentId ?? undefined,
        attemptId: attempt.id,
        metadata: { summary: `Submitted attempt ${attempt.id}` },
      });
    }

    // Auto-grade MCQ questions immediately
    const qType = attempt.question.type;
    if (qType === 'MCQ_SINGLE' || qType === 'MCQ_MULTI') {
      await this.autoGradeMCQ(
        id,
        attempt.question,
        dto.selectedOptionIds || (attempt.selectedOptionIds as string[] | null),
      );
      return this.findOne(id);
    }

    // AI-generated open-ended questions: trigger AI grading if answer key exists
    const question = attempt.question as any;
    if (question.createdBy === 'ai' && question.answerKey && question.type === 'STRUCTURED') {
      this.triggerAiGrading(attempt.id, question, dto.textResponse ?? attempt.textResponse).catch(
        (err) => this.logger.warn(`AI grading failed for attempt ${id}: ${err.message}`),
      );
      return updated;
    }

    // For other types, publish grading event for manual/AI grading
    const payload: GradeSubmissionPayload = {
      attemptId: attempt.id,
      questionId: attempt.questionId,
      studentId: attempt.studentId,
      textResponse: dto.textResponse ?? attempt.textResponse,
      maxScore: attempt.question.maxScore,
      rubricJson: attempt.question.rubricJson,
    };

    await this.eventBus.publish(EventTopics.GRADE_SUBMISSION, payload);

    return updated;
  }

  /**
   * Auto-grade MCQ questions by comparing selected options to correct answers.
   */
  private async autoGradeMCQ(
    attemptId: string,
    question: {
      id: string;
      type: string;
      options: unknown;
      correctOptionId: string | null;
      maxScore: number;
    },
    selectedOptionIds: string[] | null,
  ) {
    const options = (question.options || []) as MCQOption[];
    const selected = selectedOptionIds || [];
    let score = 0;
    let feedback = '';

    if (question.type === 'MCQ_SINGLE') {
      const correctOption =
        options.find((o) => o.isCorrect) || options.find((o) => o.id === question.correctOptionId);
      if (correctOption && selected.length === 1 && selected[0] === correctOption.id) {
        score = question.maxScore;
        feedback = 'Correct!';
      } else {
        score = 0;
        feedback = correctOption
          ? `Incorrect. The correct answer was: ${correctOption.text}`
          : 'No correct answer defined for this question.';
      }
    } else if (question.type === 'MCQ_MULTI') {
      const correctIds = new Set(options.filter((o) => o.isCorrect).map((o) => o.id));
      const correctSelected = selected.filter((id) => correctIds.has(id)).length;
      const incorrectSelected = selected.filter((id) => !correctIds.has(id)).length;
      const totalCorrect = correctIds.size;

      if (totalCorrect === 0) {
        score = 0;
        feedback = 'No correct answers defined.';
      } else {
        // Partial credit: correct selections minus incorrect selections, minimum 0
        const rawScore = Math.max(0, (correctSelected - incorrectSelected) / totalCorrect);
        score = Math.round(rawScore * question.maxScore * 100) / 100;

        if (correctSelected === totalCorrect && incorrectSelected === 0) {
          feedback = 'All correct!';
        } else {
          const missed = totalCorrect - correctSelected;
          feedback = `${correctSelected}/${totalCorrect} correct options selected.${
            incorrectSelected > 0 ? ` ${incorrectSelected} incorrect option(s) selected.` : ''
          }${missed > 0 ? ` ${missed} correct option(s) missed.` : ''}`;
        }
      }
    }

    // Create grading result
    await this.prisma.gradingResult.create({
      data: {
        attemptId,
        score,
        feedback,
        gradedBy: 'auto',
      },
    });

    // Update attempt
    await this.prisma.attempt.update({
      where: { id: attemptId },
      data: {
        status: 'graded',
        currentScore: score,
        autoFeedback: feedback,
      },
    });

    // Publish grade completed event
    const gradeCompletedPayload: GradeCompletedPayload = {
      attemptId,
      studentId: '', // will be filled by event handler
      questionId: question.id,
      score,
      feedback,
      gradedBy: 'auto',
    };
    await this.eventBus.publish(EventTopics.GRADE_COMPLETED, gradeCompletedPayload).catch(() => {});
  }

  /**
   * Trigger AI grading for AI-generated open-ended questions.
   * Uses the QuestionGenerationService to grade via LLM with Hattie feedback.
   */
  private async triggerAiGrading(
    attemptId: string,
    question: { id: string; courseId: string | null; maxScore: number; answerKey: any },
    studentAnswer: string | null,
  ) {
    if (!studentAnswer || !question.courseId) return;

    await this.prisma.attempt.update({
      where: { id: attemptId },
      data: { status: 'grading' },
    });

    try {
      // Get enabled feedback levels for this course
      const feedbackSetting = await this.prisma.courseFeedbackSetting.findUnique({
        where: { courseId: question.courseId },
      });
      const enabledLevels = (feedbackSetting?.enabledLevels as string[]) ?? ['TASK'];

      const answerKey = question.answerKey as any;
      const maxScore = answerKey?.maxScore || question.maxScore;

      // Create grading result placeholder — the grading pipeline will provide actual scoring
      const score = 0;
      const feedback = 'AI-generated question. Awaiting AI or teacher grading.';

      await this.prisma.gradingResult.create({
        data: {
          attemptId,
          score,
          feedback,
          gradedBy: 'auto',
          aiFeedbackJson: {
            levels: enabledLevels,
            answerKey: question.answerKey,
            status: 'pending_ai_grading',
          },
        },
      });

      await this.prisma.attempt.update({
        where: { id: attemptId },
        data: { status: 'submitted', currentScore: score },
      });

      // Publish GRADE_SUBMISSION so the grading pipeline handles it
      const payload: GradeSubmissionPayload = {
        attemptId,
        questionId: question.id,
        studentId: '',
        textResponse: studentAnswer,
        maxScore,
        rubricJson: question.answerKey,
      };
      await this.eventBus.publish(EventTopics.GRADE_SUBMISSION, payload);
    } catch (err: any) {
      this.logger.error(`AI grading trigger failed: ${err.message}`);
      // Fall back to submitted status for manual grading
      await this.prisma.attempt.update({
        where: { id: attemptId },
        data: { status: 'submitted' },
      });
    }
  }

  async findForReview(teacherId: string) {
    return this.prisma.attempt.findMany({
      where: {
        status: { in: ['submitted', 'grading', 'graded'] },
        question: {
          OR: [{ topic: { course: { teacherId } } }, { course: { teacherId } }],
        },
      },
      include: {
        question: {
          include: {
            topic: {
              include: {
                course: { select: { id: true, title: true } },
              },
            },
          },
        },
        student: {
          select: { id: true, name: true, email: true },
        },
        gradingResults: {
          include: {
            grader: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { submittedAt: 'asc' },
    });
  }

  async manualGrade(id: string, teacherId: string, dto: ManualGrade) {
    const attempt = await this.prisma.attempt.findUnique({
      where: { id },
      include: {
        question: {
          include: {
            topic: { include: { course: true } },
            course: true,
          },
        },
      },
    });

    if (!attempt) {
      throw new NotFoundException(`Attempt ${id} not found`);
    }

    const courseTeacherId =
      attempt.question.topic?.course?.teacherId || attempt.question.course?.teacherId;
    if (courseTeacherId !== teacherId) {
      throw new ForbiddenException('You can only grade attempts in your own courses');
    }

    if (attempt.status === 'in_progress') {
      throw new BadRequestException('Cannot grade an in-progress attempt');
    }

    if (dto.score > attempt.question.maxScore) {
      throw new BadRequestException(
        `Score cannot exceed max score of ${attempt.question.maxScore}`,
      );
    }

    await this.prisma.gradingResult.create({
      data: {
        attemptId: id,
        score: dto.score,
        feedback: dto.feedback,
        gradedBy: 'manual',
        graderId: teacherId,
      },
    });

    await this.prisma.attempt.update({
      where: { id },
      data: {
        status: 'graded',
        currentScore: dto.score,
      },
    });

    // Publish grade completed event
    const gradeCompletedPayload: GradeCompletedPayload = {
      attemptId: id,
      studentId: attempt.studentId,
      questionId: attempt.questionId,
      score: dto.score,
      feedback: dto.feedback,
      gradedBy: 'manual',
    };

    await this.eventBus.publish(EventTopics.GRADE_COMPLETED, gradeCompletedPayload);

    return this.findOne(id);
  }
}
