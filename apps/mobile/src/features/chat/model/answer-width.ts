/**
 * Whether an answer's bubble takes the column's whole width (TER-1361) instead of shrinking to its text.
 *
 * A bubble that shrinks to its content gets its width from its text, while the text inside a Markdown
 * block that is laid out as a row (a list item: bullet + `flex: 1` content; a table row) gets its
 * height from that width. On iOS that loop could leave the bubble with a stale height after the thread
 * re-laid out (the "Conversa compactada" banner coming in): the rest of a long answer drew past its
 * bubble, over the rows after it. An answer with blocks — any second line, or a block on its single
 * line — is long anyway, so it fills the column and its text is measured against a fixed width. A short
 * one-line answer keeps the bubble as wide as its words.
 */
const BLOCK_START = /^(?:[-*+]\s|\d+[.)]\s|#|>|\||```|~~~)/;

export function fillsColumn(text: string): boolean {
  const body = text.trim();
  return body.includes('\n') || BLOCK_START.test(body);
}
