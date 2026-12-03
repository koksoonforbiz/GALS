import CollabWorkspace from '../../../features/collab/workspace/CollabWorkspace';
import { staffCollabActions } from './staffCollabActions';

/**
 * The group workspace on the staff door (read only, plus removal on
 * request). Its own lazy chunk, so the staff entry only gains the import
 * stub, and the student bundle never carries staff paths.
 */
export default function StaffCollabWorkspace() {
  return (
    <CollabWorkspace
      backTo={(courseId) => `/teacher/courses/${courseId}`}
      staffActions={staffCollabActions}
    />
  );
}
