export interface GenerateCardsDto {
  /** Either ≥20 chars or empty — empty triggers RAG-over-course fallback. */
  selectedText: string;
  courseId: string;
  contentId?: string;
  pageType?: string;
  /** Dialogue course: limit the no-selection fallback to this session's
   *  sources (the student's other sessions are left out). */
  dialogueSessionId?: string;
  /** Optional topic hint for the RAG fallback. */
  topic?: string;
  cardCount?: number; // default 5, min 1, max 15
  documentId?: string;
  pageNumber?: number;
}

export interface ReviewCardDto {
  quality: 'again' | 'hard' | 'good' | 'easy';
}
