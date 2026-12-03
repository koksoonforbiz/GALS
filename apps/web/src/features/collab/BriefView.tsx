import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

/**
 * Project brief, read only. The HTML is parsed through the Tiptap schema, so
 * only known nodes and safe links survive (no scripts, no unknown attributes).
 */
export default function BriefView({ html }: { html: string }) {
  const editor = useEditor({ editable: false, extensions: [StarterKit], content: html }, [html]);
  return <EditorContent editor={editor} className="prose prose-sm max-w-none" />;
}
