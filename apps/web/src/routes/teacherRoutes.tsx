import type { RouteObject } from 'react-router-dom';
import { lazy, Suspense, type ReactNode } from 'react';
import { RoleRoute } from '../components/RoleRoute';
import { TeacherDashboard } from '../pages/teacher/TeacherDashboard';
import { CoursesPage } from '../pages/teacher/CoursesPage';
import { CourseBuilderPage } from '../pages/teacher/CourseBuilderPage';
import { QuestionsPage } from '../pages/teacher/QuestionsPage';
import { AssessmentsPage } from '../pages/teacher/AssessmentsPage';
import { ReviewPage } from '../pages/teacher/ReviewPage';
import { AttemptDetailPage } from '../pages/teacher/AttemptDetailPage';
import { CourseStudioPage } from '../pages/teacher/CourseStudioPage';
import { AiSettingsPage } from '../pages/teacher/AiSettingsPage';
import { PromptSettingsPage } from '../pages/teacher/PromptSettingsPage';
import { QuestionGenerationPage } from '../pages/teacher/QuestionGenerationPage';
import { UserManagementPage } from '../pages/teacher/UserManagementPage';
import { BulkUserProvisioningPage } from '../pages/teacher/BulkUserProvisioningPage';
import { StudentLogPage } from '../pages/teacher/student-logs/StudentLogPage';
import { SessionTimelinePage } from '../pages/dashboard/SessionTimelinePage';
import { StudentTextMiningPage } from '../features/text-mining/pages/StudentTextMiningPage';
import { EfaAdminPage } from '../pages/teacher/efa/EfaAdminPage';
import { EfaCodingPage } from '../pages/teacher/efa/EfaCodingPage';
import { KnowledgeTestsAdminPage } from '../pages/teacher/knowledge/KnowledgeTestsAdminPage';
import { BatteryAdminPage } from '../pages/teacher/battery/BatteryAdminPage';
import { AnnouncementsPage } from '../pages/teacher/AnnouncementsPage';

// Teacher/admin routes, moved verbatim from App.tsx. Only ever mounted by
// the admin entry; the student bundle must not import this module
// (enforced by .dependency-cruiser.cjs).
// Collaborative project course: a group's workspace, read only for staff
// (docs/collab/DESIGN.md I4). Own lazy chunk.
const StaffCollabWorkspace = lazy(() => import('../pages/teacher/collab/StaffCollabWorkspace'));
// A group's dashboard: contribution, thinking process, actions, sequences. Own lazy chunk.
const GroupDashboard = lazy(() => import('../pages/teacher/collab/GroupDashboard'));
// "Server not backed up for 3 days" banner on every staff page. Own lazy chunk.
const BackupReminder = lazy(() => import('../components/teacher/BackupReminder'));
// "Student passed 75% of their AI allowance" banner: raise or keep the limit.
const AiAllowanceAlerts = lazy(() => import('../components/teacher/AiAllowanceAlerts'));

function staff(page: ReactNode): ReactNode {
  return (
    <RoleRoute allowedRoles={['teacher', 'admin']}>
      <Suspense fallback={null}>
        <BackupReminder />
        <AiAllowanceAlerts />
      </Suspense>
      {page}
    </RoleRoute>
  );
}

export const teacherRoutes: RouteObject[] = [
  { path: '/teacher', element: staff(<TeacherDashboard />) },
  { path: '/teacher/courses', element: staff(<CoursesPage />) },
  { path: '/teacher/courses/:courseId', element: staff(<CourseBuilderPage />) },
  {
    path: '/teacher/collab/:courseId/groups/:groupId',
    element: staff(
      <Suspense fallback={null}>
        <StaffCollabWorkspace />
      </Suspense>,
    ),
  },
  {
    path: '/teacher/collab/:courseId/groups/:groupId/dashboard',
    element: staff(
      <Suspense fallback={null}>
        <GroupDashboard />
      </Suspense>,
    ),
  },
  { path: '/teacher/studio/:courseId', element: staff(<CourseStudioPage />) },
  { path: '/teacher/courses/:courseId/prompts', element: staff(<PromptSettingsPage />) },
  { path: '/teacher/courses/:courseId/efa', element: staff(<EfaAdminPage />) },
  { path: '/teacher/courses/:courseId/efa/coding', element: staff(<EfaCodingPage />) },
  {
    path: '/teacher/courses/:courseId/knowledge-tests',
    element: staff(<KnowledgeTestsAdminPage />),
  },
  { path: '/teacher/courses/:courseId/battery', element: staff(<BatteryAdminPage />) },
  {
    path: '/teacher/courses/:courseId/generate-questions',
    element: staff(<QuestionGenerationPage />),
  },
  { path: '/teacher/ai-settings', element: staff(<AiSettingsPage />) },
  { path: '/teacher/announcements', element: staff(<AnnouncementsPage />) },
  { path: '/teacher/questions', element: staff(<QuestionsPage />) },
  { path: '/teacher/assessments', element: staff(<AssessmentsPage />) },
  { path: '/teacher/review', element: staff(<ReviewPage />) },
  { path: '/teacher/attempt/:attemptId', element: staff(<AttemptDetailPage />) },
  { path: '/teacher/user-management', element: staff(<UserManagementPage />) },
  { path: '/teacher/users/bulk', element: staff(<BulkUserProvisioningPage />) },
  { path: '/teacher/students/:studentId/logs', element: staff(<StudentLogPage />) },
  { path: '/teacher/students/:studentId/text-mining', element: staff(<StudentTextMiningPage />) },
  // The one teacher route outside /teacher — keep it with the teacher set.
  { path: '/dashboard/sessions/:sessionId/timeline', element: staff(<SessionTimelinePage />) },
];
