import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma';
import { CollabConfigService } from './collab-config.service';

interface StaffRequest {
  user?: { id: string; role: string };
  params?: Record<string, string | undefined>;
  collabCourseId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Staff access to a collab course's admin routes (/api/collab/admin/*,
 * private door). Finds the course from whichever id the route carries
 * (courseId, projectId, groupId, milestoneId, resourceId), then:
 *   - the course must be an enabled collab course, else 404;
 *   - teachers only for their own course, admins any, else 403.
 * Sets req.collabCourseId for the handler.
 */
@Injectable()
export class CollabStaffGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: CollabConfigService,
  ) {}

  async resolveCourseId(params: Record<string, string | undefined>): Promise<string | null> {
    const id = (k: string) => (params[k] && UUID.test(params[k]!) ? params[k]! : null);
    if (id('courseId')) return id('courseId');
    const projectId =
      id('projectId') ??
      (id('groupId')
        ? (await this.prisma.collabGroup.findUnique({ where: { id: id('groupId')! } }))?.projectId
        : null) ??
      (id('milestoneId')
        ? (await this.prisma.collabMilestone.findUnique({ where: { id: id('milestoneId')! } }))
            ?.projectId
        : null) ??
      (id('resourceId')
        ? (await this.prisma.collabResource.findUnique({ where: { id: id('resourceId')! } }))
            ?.projectId
        : null);
    if (!projectId) return null;
    const project = await this.prisma.collabProject.findUnique({
      where: { id: projectId },
      select: { courseId: true },
    });
    return project?.courseId ?? null;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<StaffRequest>();
    const user = req.user;
    if (!user) throw new ForbiddenException();
    const courseId = await this.resolveCourseId(req.params ?? {});
    if (!courseId || !(await this.config.isCollabCourse(courseId))) throw new NotFoundException();
    if (user.role !== 'admin') {
      const course = await this.prisma.course.findUnique({
        where: { id: courseId },
        select: { teacherId: true },
      });
      if (user.role !== 'teacher' || course?.teacherId !== user.id)
        throw new ForbiddenException('Not your course');
    }
    req.collabCourseId = courseId;
    return true;
  }
}
