/**
 * Copy buttons (chatbot, collab AI assistant, notes) write to the clipboard
 * through the Clipboard API, which fires no `copy` event, so the clipboard
 * collector (useInteractionLogger.ts) would miss them. copyText() writes the
 * text and announces it, and the collector records it like a keyboard copy
 * (action "copy", the text, where it came from).
 */
export const COPY_EVENT = 'gals:copy';

export interface CopyInfo {
  /** What was copied from, e.g. "chatbot-reply", "collab-ai-reply", "notes". */
  source?: string;
  /** The AI output it came from, when it is one (copy provenance). */
  matchedTurnId?: string;
  sourceChannel?: string;
}

export async function copyText(text: string, info: CopyInfo = {}): Promise<void> {
  await navigator.clipboard.writeText(text);
  try {
    window.dispatchEvent(new CustomEvent(COPY_EVENT, { detail: { text, ...info } }));
  } catch {
    // capture never blocks the learner
  }
}
