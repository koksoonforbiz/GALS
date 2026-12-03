import type { INestApplicationContext } from '@nestjs/common';
import { PrismaService } from '../prisma';
import {
  UserManagementService,
  generateTemporaryPassword,
} from '../user-management/user-management.service';
import { CollabAdminService } from './collab-admin.service';

/**
 * Demo content for the collaborative project course (Prompt 3). Creates, if
 * missing: a demo teacher, the course "Collaborative Project (Demo)", two
 * case projects with synthetic material, milestones, 2 groups and 8 demo
 * students (demo.collab01 to 08), all through the normal code paths:
 *   - accounts through UserManagementService.bulkProvisionUsers (password
 *     policy, temporary password, forced change at first sign-in, and the
 *     server's MFA_REQUIRED_ROLES; no bypass of any kind);
 *   - files through CollabAdminService.uploadResource (type check, ClamAV,
 *     MinIO).
 * Every demo account is flagged in collab_demo_account (excluded from
 * research exports). Idempotent: running it again creates nothing new and
 * never resets a password. Initial passwords are returned once, for the
 * console; they are never written to the repository.
 */

export const DEMO_COURSE_TITLE = 'Collaborative Project (Demo)';
export const DEMO_TEACHER_LOGIN = 'demo.collab.teacher';
export const DEMO_STUDENT_LOGINS = Array.from(
  { length: 8 },
  (_, i) => `demo.collab${String(i + 1).padStart(2, '0')}`,
);
const DEMO_EMAIL_DOMAIN = 'demo.gals.test';

export interface DemoSeedResult {
  courseId: string;
  created: string[];
  existing: string[];
  credentials: Array<{ loginId: string; role: string; password: string }>;
}

const dayMs = 24 * 60 * 60 * 1000;

/** Quarterly figures of a fictional retailer, deterministic so the CSV is stable. */
export function financialCaseCsv(): string {
  let seed = 20261203;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const rows = [
    'quarter,revenue_sgd,cost_of_goods_sgd,operating_expenses_sgd,net_income_sgd,cash_sgd,receivables_sgd,inventory_sgd,online_share_pct,headcount',
  ];
  let revenue = 4_200_000;
  let cash = 1_900_000;
  let headcount = 58;
  for (let year = 2023; year <= 2026; year++) {
    for (let q = 1; q <= 4; q++) {
      if (year === 2026 && q > 2) break;
      const season = q === 4 ? 1.22 : q === 1 ? 0.88 : 1.0;
      revenue = Math.round(revenue * (1.012 + rnd() * 0.03));
      const rev = Math.round(revenue * season);
      const cogs = Math.round(rev * (0.56 + rnd() * 0.05));
      const opex = Math.round(
        rev * (0.27 + rnd() * 0.04) + (year === 2025 && q === 2 ? 380_000 : 0),
      );
      const net = rev - cogs - opex;
      cash = Math.max(150_000, Math.round(cash + net * 0.8 - 120_000));
      const receivables = Math.round(rev * (0.18 + (year >= 2025 ? 0.06 : 0) + rnd() * 0.02));
      const inventory = Math.round(rev * (0.35 + rnd() * 0.08));
      const online = Math.min(48, Math.round(14 + (year - 2023) * 7 + q * 1.5 + rnd() * 2));
      headcount += rnd() > 0.5 ? 1 : 0;
      rows.push(
        [
          `${year}-Q${q}`,
          rev,
          cogs,
          opex,
          net,
          cash,
          receivables,
          inventory,
          online,
          headcount,
        ].join(','),
      );
    }
  }
  return rows.join('\n') + '\n';
}

/** Storage inventory of a fictional company, with deliberate misconfigurations. */
export function cloudCaseCsv(): string {
  const rows = [
    'bucket_name,region,public_access,encryption,versioning,access_logging,last_accessed,contents,owner_team',
    'pck-menu-images,ap-southeast-1,public-read,AES256,off,off,2026-11-29,menu photos for the website,marketing',
    'pck-order-exports,ap-southeast-1,public-read,none,off,off,2026-11-30,daily customer order exports (names; phone numbers; addresses),operations',
    'pck-pos-backups,ap-southeast-1,private,AES256,on,on,2026-11-30,point-of-sale database backups,engineering',
    'pck-supplier-invoices,ap-southeast-2,private,none,off,off,2026-08-14,supplier invoices (PDF),finance',
    'pck-dev-scratch,us-east-1,public-read-write,none,off,off,2025-12-02,test files from a 2025 hackathon,engineering',
    'pck-staff-rosters,ap-southeast-1,authenticated-read,AES256,off,off,2026-11-28,weekly staff rosters with contact numbers,people',
    'pck-analytics-lake,ap-southeast-1,private,KMS,on,on,2026-11-30,aggregated sales data,data',
    'pck-delivery-app-logs,ap-southeast-1,private,AES256,off,off,2026-11-30,delivery app logs (device ids; GPS traces),engineering',
  ];
  return rows.join('\n') + '\n';
}

const FIN_BRIEF = `<h2>Harbourline Outfitters: should we expand online?</h2>
<p>Harbourline Outfitters is a fictional Singapore retailer of outdoor clothing with eight shops and a growing web store. The board wants to know whether to move money from opening a ninth shop into the online business.</p>
<p><strong>Your task as a group:</strong> use the quarterly figures in the dataset to explain how the business has changed since 2023, find what is driving profit and cash, and recommend what the board should do next year. Back every claim with numbers.</p>
<ul><li>Look at revenue, margins, cash and working capital over time.</li><li>Notice the unusual quarter in 2025 and explain how you treat it.</li><li>State your assumptions and the risks of your recommendation.</li></ul>
<p>All names and figures are invented for teaching.</p>`;

const CLOUD_BRIEF = `<h2>Pelican Cloud Kitchens: what is exposed?</h2>
<p>Pelican Cloud Kitchens is a fictional food delivery company. A customer found an order file from Pelican on a search engine. You are the response team.</p>
<p><strong>Your task as a group:</strong> use the storage inventory to find every bucket that puts the company or its customers at risk, rank them, and write a short plan to fix them this week and keep them fixed.</p>
<ul><li>Explain each risk in plain words: who could see or change what.</li><li>Say which fixes come first and why.</li><li>Suggest checks that would stop this happening again.</li></ul>
<p>All names and data are invented for teaching.</p>`;

export async function seedCollabDemo(
  app: INestApplicationContext,
  opts: { actorEmail: string; now?: Date },
): Promise<DemoSeedResult> {
  const prisma = app.get(PrismaService);
  const users = app.get(UserManagementService);
  const admin = app.get(CollabAdminService);
  const now = opts.now ?? new Date();
  const result: DemoSeedResult = { courseId: '', created: [], existing: [], credentials: [] };

  const actor = await prisma.user.findFirst({
    where: { email: opts.actorEmail, role: 'admin' },
    select: { id: true },
  });
  if (!actor) throw new Error(`No admin account with email ${opts.actorEmail}`);

  const provision = async (
    loginId: string,
    name: string,
    role: 'student' | 'teacher',
    enrollCourseId?: string,
  ) => {
    const found = await prisma.user.findFirst({ where: { loginId }, select: { id: true } });
    if (found) {
      result.existing.push(loginId);
      if (enrollCourseId) {
        await prisma.enrollment.upsert({
          where: { studentId_courseId: { studentId: found.id, courseId: enrollCourseId } },
          create: { studentId: found.id, courseId: enrollCourseId },
          update: { status: 'ACTIVE' },
        });
      }
      return found.id;
    }
    const password = generateTemporaryPassword();
    const res = await users.bulkProvisionUsers(actor.id, {
      rows: [{ email: `${loginId}@${DEMO_EMAIL_DOMAIN}`, loginId, password, name, role }],
      ...(enrollCourseId ? { enrollCourseId } : {}),
    });
    const row = res.results[0];
    if (!row || row.status !== 'created' || !row.userId) {
      throw new Error(`Could not create ${loginId}: ${row?.message ?? 'unknown error'}`);
    }
    result.created.push(loginId);
    result.credentials.push({ loginId, role, password });
    return row.userId;
  };

  const flagDemo = (userId: string, label: string) =>
    prisma.collabDemoAccount.upsert({ where: { userId }, create: { userId, label }, update: {} });

  // Teacher and course.
  const teacherId = await provision(DEMO_TEACHER_LOGIN, 'Demo Teacher', 'teacher');
  await flagDemo(teacherId, 'demo teacher');
  let course = await prisma.course.findFirst({
    where: { title: DEMO_COURSE_TITLE, teacherId, archivedAt: null },
  });
  if (!course) {
    course = await admin.createCourse(
      { id: teacherId },
      {
        title: DEMO_COURSE_TITLE,
        description: 'Demo of the collaborative project course: two case projects, groups of four.',
      },
    );
    result.created.push(`course: ${DEMO_COURSE_TITLE}`);
  } else {
    await prisma.collabCourseConfig.upsert({
      where: { courseId: course.id },
      create: { courseId: course.id, enabled: true, createdBy: teacherId },
      update: { enabled: true },
    });
    result.existing.push(`course: ${DEMO_COURSE_TITLE}`);
  }
  if (course.status !== 'PUBLISHED' || course.visibility !== 'PRIVATE') {
    course = await prisma.course.update({
      where: { id: course.id },
      data: { status: 'PUBLISHED', visibility: 'PRIVATE' },
    });
  }
  result.courseId = course.id;

  // Students, enrolled in the course.
  const studentIds: string[] = [];
  for (const [i, loginId] of DEMO_STUDENT_LOGINS.entries()) {
    const id = await provision(
      loginId,
      `Demo Student ${String(i + 1).padStart(2, '0')}`,
      'student',
      course.id,
    );
    await flagDemo(id, 'demo student');
    studentIds.push(id);
  }

  // Projects, material, milestones, groups.
  const cases = [
    {
      title: 'Financial analytics: Harbourline Outfitters',
      topic: 'Financial analytics',
      brief: FIN_BRIEF,
      file: {
        name: 'harbourline_quarterly_figures.csv',
        body: financialCaseCsv(),
        title: 'Quarterly figures 2023 to 2026',
      },
      group: 'Group A',
      members: studentIds.slice(0, 4),
    },
    {
      title: 'Cloud security: Pelican Cloud Kitchens',
      topic: 'Cloud security',
      brief: CLOUD_BRIEF,
      file: {
        name: 'pelican_storage_inventory.csv',
        body: cloudCaseCsv(),
        title: 'Storage inventory',
      },
      group: 'Group B',
      members: studentIds.slice(4, 8),
    },
  ];
  for (const c of cases) {
    let project = await prisma.collabProject.findFirst({
      where: { courseId: course.id, title: c.title, archivedAt: null },
    });
    if (!project) {
      project = await admin.createProject(
        course.id,
        { id: teacherId },
        { title: c.title, topic: c.topic },
      );
      await admin.updateProject(project.id, { briefHtml: c.brief });
      result.created.push(`project: ${c.title}`);
    } else {
      result.existing.push(`project: ${c.title}`);
    }
    const hasFile = await prisma.collabResource.findFirst({
      where: { projectId: project.id, title: c.file.title, archivedAt: null },
    });
    if (!hasFile) {
      const buffer = Buffer.from(c.file.body, 'utf8');
      await admin.uploadResource(
        course.id,
        project.id,
        { id: teacherId },
        {
          originalname: c.file.name,
          mimetype: 'text/csv',
          size: buffer.length,
          buffer,
        },
        c.file.title,
      );
    }
    const milestones = [
      ['Proposal', 'One page: the question you will answer and how.', 14],
      ['Analysis', 'Your analysis with charts or tables and what they show.', 35],
      ['Final report', 'Recommendation, evidence, risks, and who did what.', 56],
    ] as const;
    for (const [title, description, days] of milestones) {
      const exists = await prisma.collabMilestone.findFirst({
        where: { projectId: project.id, title, archivedAt: null },
      });
      if (!exists) {
        await admin.createMilestone(project.id, {
          title,
          description,
          dueAt: new Date(now.getTime() + days * dayMs).toISOString(),
        });
      }
    }
    let group = await prisma.collabGroup.findFirst({
      where: { projectId: project.id, name: c.group, archivedAt: null },
    });
    if (!group) {
      group = await admin.createGroup(project.id, { id: teacherId }, { name: c.group });
      result.created.push(`group: ${c.group}`);
    }
    for (const userId of c.members) {
      await admin.addMember(course.id, group.id, { id: teacherId }, userId);
    }
  }
  return result;
}
