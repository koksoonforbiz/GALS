import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { collabCourseStatus, type CollabCourseStatus } from '../../lib/collab/collabStatus';

/**
 * Collaborative project course entry (Prompt 2 stub). Loaded lazily, in its
 * own chunk. Shows something only for a collab course; for any other course
 * (or while the feature is off) it sends the student to the normal course page.
 */
export default function CollabCourseStub() {
  const { courseId = '' } = useParams<{ courseId: string }>();
  const [status, setStatus] = useState<CollabCourseStatus | null>(null);

  useEffect(() => {
    let live = true;
    collabCourseStatus(courseId).then((s) => live && setStatus(s));
    return () => {
      live = false;
    };
  }, [courseId]);

  if (status === null) {
    return <div className="p-6 text-sm text-gray-500">Loading…</div>;
  }
  if (status === 'not-collab') {
    return <Navigate to={`/student/courses/${courseId}`} replace />;
  }
  if (status === 'no-access') {
    return (
      <div className="p-6 text-sm text-gray-700">
        You are not enrolled in this course. Please ask your teacher to add you.
      </div>
    );
  }
  return (
    <div className="p-6" data-testid="collab-course-stub">
      <h1 className="text-lg font-semibold text-gray-900">Collaborative project</h1>
      <p className="mt-2 text-sm text-gray-600">
        Your group workspace is being set up. Please check back soon.
      </p>
      <Link
        to="/student/courses"
        className="mt-4 inline-block text-sm text-blue-600 hover:underline"
      >
        Back to my courses
      </Link>
    </div>
  );
}
