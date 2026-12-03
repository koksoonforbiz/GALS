import { api, ApiError } from '../../lib/api';

/**
 * Collaborative project course: is the feature on, and is this course a
 * collab course? (docs/collab/DESIGN.md D2.) Lives in the lazy collab chunk.
 *
 * - `/api/collab/health` answers 404 while COLLAB_ENABLED is off: read as off.
 *   Asked once per page load.
 * - `/api/collab/courses/:id/context` answers 404 for a course that is not
 *   collab, 403 for a student who is not enrolled.
 */
let enabledPromise: Promise<boolean> | null = null;

export function collabEnabled(): Promise<boolean> {
  enabledPromise ??= api
    .get<{ enabled: boolean }>('/collab/health')
    .then((r) => r.enabled === true)
    .catch(() => false);
  return enabledPromise;
}

export type CollabCourseStatus = 'collab' | 'not-collab' | 'no-access';

export async function collabCourseStatus(courseId: string): Promise<CollabCourseStatus> {
  if (!(await collabEnabled())) return 'not-collab';
  try {
    const r = await api.get<{ collab: boolean }>(`/collab/courses/${courseId}/context`);
    return r.collab ? 'collab' : 'not-collab';
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return 'no-access';
    return 'not-collab';
  }
}

/** Test hook: forget the cached health answer. */
export function resetCollabStatusForTests(): void {
  enabledPromise = null;
}
