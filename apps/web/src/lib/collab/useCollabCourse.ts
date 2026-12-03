import { useEffect, useState } from 'react';
import { collabCourseStatus, type CollabCourseStatus } from './collabStatus';

/**
 * Whether a course is a collaborative project course (DESIGN.md I5, I6).
 * null while unknown. With COLLAB_ENABLED off this costs one cached
 * /api/collab/health request per page load and returns 'not-collab'.
 */
export function useCollabCourse(courseId: string | undefined | null): CollabCourseStatus | null {
  const [status, setStatus] = useState<CollabCourseStatus | null>(null);
  useEffect(() => {
    if (!courseId) return;
    let live = true;
    setStatus(null);
    collabCourseStatus(courseId).then((s) => live && setStatus(s));
    return () => {
      live = false;
    };
  }, [courseId]);
  return status;
}
