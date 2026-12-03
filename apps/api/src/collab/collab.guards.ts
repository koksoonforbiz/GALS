import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma';
import { CollabConfigService, collabEnabled } from './collab-config.service';

/** 404 for every collab route while COLLAB_ENABLED is not "true". */
@Injectable()
export class CollabEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (!collabEnabled()) throw new NotFoundException();
    return true;
  }
}

interface CollabRequest {
  user?: { id: string; role: string };
  params?: Record<string, string | undefined>;
}

/**
 * Student and staff access to a collab course (`:courseId` route param).
 * Runs after JwtAuthGuard and RolesGuard (account state and MFA are checked
 * there).
 *   - the course must be an enabled collab course, else 404 (not revealed);
 *   - students need an ACTIVE enrolment, else 403;
 *   - teachers only for their own course, admins any.
 * Group membership is added with its table (Prompt 3). Consent comes from the
 * study consent form, as for the prompting course (DESIGN.md D9, decision
 * 2026-12-03), so there is no in-app consent check here.
 */
@Injectable()
export class CollabAccessGuard implements CanActivate {
  constructor(
    private readonly config: CollabConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<CollabRequest>();
    const user = req.user;
    const courseId = req.params?.courseId;
    if (!user) throw new ForbiddenException();
    if (!courseId || !(await this.config.isCollabCourse(courseId))) throw new NotFoundException();

    if (user.role === 'admin') return true;
    if (user.role === 'teacher') {
      const course = await this.prisma.course.findUnique({
        where: { id: courseId },
        select: { teacherId: true },
      });
      if (course?.teacherId === user.id) return true;
      throw new ForbiddenException('Not your course');
    }
    const enrolment = await this.prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId: user.id, courseId } },
      select: { status: true },
    });
    if (enrolment?.status === 'ACTIVE') return true;
    throw new ForbiddenException('Not enrolled in this course');
  }
}
