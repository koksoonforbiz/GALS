import type { RouteObject } from 'react-router-dom';
import { lazy, Suspense, type ReactNode } from 'react';
import { RoleRoute } from '../components/RoleRoute';
import { BiometricsWrapper } from '../components/student/BiometricsWrapper';
import { StudentDashboard } from '../pages/student/StudentDashboard';
import { StudentAssessmentsPage } from '../pages/student/StudentAssessmentsPage';
import { StudentResultsPage } from '../pages/student/StudentResultsPage';
import { AttemptPage } from '../pages/student/AttemptPage';
import { AssessmentAttemptPage } from '../pages/student/AssessmentAttemptPage';
import { CatalogPage } from '../pages/student/CatalogPage';
import { MyCoursesPage } from '../pages/student/MyCoursesPage';
import { StudentCourseViewPage } from '../pages/student/StudentCourseViewPage';
import { ReviewQueuePage } from '../pages/student/ReviewQueuePage';
import { DialogueLearning } from '../pages/student/DialogueLearning';
import { DialogueSessionHistory } from '../pages/student/DialogueSessionHistory';
import { ChatHistoryPage } from '../pages/student/ChatHistoryPage';
import { PuzzlesPage } from '../pages/student/puzzles/PuzzlesPage';
import { BatteryPage } from '../pages/student/battery/BatteryPage';
import { KnowledgeTestPage } from '../pages/student/knowledge/KnowledgeTestPage';

// Collaborative project course (docs/collab/DESIGN.md section 6): its own lazy
// chunk, fetched only when a collab route is opened.
const CollabCourseStub = lazy(() => import('../features/collab/CollabCourseStub'));
// The workspace route adds lesson-style sensing (Prompt 9); staff use CollabWorkspace directly.
const CollabWorkspace = lazy(() => import('../features/collab/workspace/StudentWorkspaceRoute'));

// Student routes, moved verbatim from App.tsx. Wrappers (RoleRoute,
// BiometricsWrapper) are unchanged; see docs/two-door/route-table.md.
function student(page: ReactNode): ReactNode {
  return <RoleRoute allowedRoles={['student']}>{page}</RoleRoute>;
}

function studentBiometric(page: ReactNode): ReactNode {
  return student(<BiometricsWrapper>{page}</BiometricsWrapper>);
}

// Timed pages: webcam recording (camera must stay on) without eye tracking.
function studentWebcam(page: ReactNode): ReactNode {
  return student(<BiometricsWrapper mode="webcam">{page}</BiometricsWrapper>);
}

export const studentRoutes: RouteObject[] = [
  { path: '/student', element: student(<StudentDashboard />) },
  { path: '/student/assessments', element: student(<StudentAssessmentsPage />) },
  { path: '/student/results', element: student(<StudentResultsPage />) },
  { path: '/student/attempt/:attemptId', element: studentBiometric(<AttemptPage />) },
  {
    path: '/student/courses/:courseId/assessment/:assessmentId',
    element: studentBiometric(<AssessmentAttemptPage />),
  },
  { path: '/student/catalog', element: student(<CatalogPage />) },
  { path: '/student/courses', element: student(<MyCoursesPage />) },
  { path: '/student/courses/:courseId', element: studentBiometric(<StudentCourseViewPage />) },
  {
    path: '/student/collab/:courseId/groups/:groupId',
    element: student(
      <Suspense fallback={null}>
        <CollabWorkspace />
      </Suspense>,
    ),
  },
  {
    path: '/student/collab/:courseId',
    element: student(
      <Suspense fallback={null}>
        <CollabCourseStub />
      </Suspense>,
    ),
  },
  // Attention and memory puzzles: studentWebcam(): webcam recorded and kept on,
  // no eye tracking; screen + DOM in the gentle replay mode (notice v2,
  // docs/EF_battery_v2/CONSENT_NOTICE.md).
  {
    path: '/student/courses/:courseId/puzzles/:occasion',
    element: studentWebcam(<PuzzlesPage />),
  },
  // Knowledge checks (docs/assessments/): recorded like the puzzles. Not
  // /assessment/…: that path belongs to the quiz feature above.
  {
    path: '/student/courses/:courseId/knowledge-check/:kind',
    element: studentWebcam(<KnowledgeTestPage />),
  },
  {
    path: '/student/courses/:courseId/knowledge-check/:kind/:sessionNo',
    element: studentWebcam(<KnowledgeTestPage />),
  },
  // KC-tagged pre/post battery (docs/assessment/IMPLEMENTATION_PLAN.md):
  // recorded like the knowledge checks; the assessment lock keeps an open
  // occasion on screen until it is submitted.
  { path: '/student/courses/:courseId/battery/:slug', element: studentWebcam(<BatteryPage />) },
  { path: '/student/review-queue', element: student(<ReviewQueuePage />) },
  { path: '/student/courses/:courseId/dialogue', element: studentBiometric(<DialogueLearning />) },
  {
    path: '/student/courses/:courseId/dialogue/sessions',
    element: student(<DialogueSessionHistory />),
  },
  { path: '/student/chat-history', element: student(<ChatHistoryPage />) },
];
