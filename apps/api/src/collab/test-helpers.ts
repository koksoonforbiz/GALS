import type { PrismaService } from '../prisma';

/**
 * Empty every collab table in the test database. TRUNCATE (not DELETE) because
 * collab_doc_update is append-only: its trigger refuses row deletes, and
 * TRUNCATE does not fire row triggers. Test databases only.
 */
export async function wipeCollabTables(prisma: PrismaService): Promise<void> {
  if (!/_test(?:[/?]|$)/i.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('wipeCollabTables refused: not the test database');
  }
  await prisma.$executeRawUnsafe(
    `TRUNCATE collab_peer_rating, collab_meeting_log, collab_probe_response, collab_session_link, collab_paste_provenance, collab_source, collab_copy_event, collab_ai_link, collab_ai_message, collab_ai_conversation, collab_comment, collab_comment_thread, collab_chat_reaction, collab_chat_read, collab_chat_message,
      collab_attachment, collab_submission, collab_doc_update, collab_doc_snapshot, collab_doc_client, collab_document,
      collab_group_member, collab_group, collab_milestone, collab_resource, collab_project,
      collab_demo_account, collab_course_config`,
  );
  await prisma.courseFeatureFlag.deleteMany({ where: { flag: { startsWith: 'collab_' } } });
}
