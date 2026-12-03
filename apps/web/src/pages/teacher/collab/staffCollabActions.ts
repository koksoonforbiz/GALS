import { api } from '../../../lib/api';
import type { StaffCollabActions } from '../../../features/collab/workspace/chatModel';

/**
 * Staff-door actions in the group workspace (Prompt 6): remove a chat
 * message or file on request, with a reason (security log). Lives in the
 * staff tree so the student bundle never contains these routes.
 */
export const staffCollabActions: StaffCollabActions = {
  removeMessage: (groupId, messageId, reason) =>
    api.post(`/collab/admin/groups/${groupId}/messages/${messageId}/remove`, { reason }),
  removeAttachment: (groupId, attachmentId, reason) =>
    api.post(`/collab/admin/groups/${groupId}/attachments/${attachmentId}/remove`, { reason }),
  listAiConversations: async (groupId) =>
    (
      await api.get<{
        conversations: Awaited<ReturnType<StaffCollabActions['listAiConversations']>>;
      }>(`/collab/admin/groups/${groupId}/ai-conversations`)
    ).conversations,
};
