import type { AttachmentRow } from '../db/repositories/chat-attachments.js';
import { cleanMemoryText } from '../memory/text.js';
import { spokenTranscripts } from './attachments/context.js';

type Spoken = Pick<AttachmentRow, 'kind' | 'status' | 'extracted_text'>;

const RELAY = (ref: string) =>
  `To relay what it asks to a tab, or to a tool that takes on_behalf_of (send_input, send_whatsapp), pass on_behalf_of: ["${ref}"], or the tab reads the text as your own words; when a subagent will send it, put the ref in its prompt and tell it to pass it.`;

/**
 * The line that hands the concierge the ref of a message the person sent (TER-1037), so it can pass
 * it to `send_input`'s `on_behalf_of` without searching for it: before this, a relayed order reached
 * the tab marked as the assistant's own words and the tab refused it. Only the person's message gets one
 * (`start`): a wake or a decision's re-injection is the server's text, not the person's. The ref names
 * the chat message; `verifyOnBehalfOf` resolves it. A message with words gets one: typed text, or an
 * audio clip whose transcript is ready (TER-1308: a voice message is the person's words too, and the
 * person driving cannot type). Files alone, or audio still being transcribed, get none: the ref only
 * backs words the tab can read in full. English, like every text the model reads.
 */
export function messageRefLine(messageId: string, text: string, rows: readonly Spoken[] = []): string | null {
  const typed = cleanMemoryText(text).length > 0;
  const spoken = spokenTranscripts(rows).length;
  if (!typed && spoken === 0) return null;
  const ref = `message:${messageId}`;
  if (spoken === 0) return `[termhub] The person typed the message below; its ref is ${ref}. ${RELAY(ref)}`;
  const what = typed ? 'typed the message below and recorded audio with it' : `sent the message below as audio`;
  return `[termhub] The person ${what}; its ref is ${ref}. The transcript of their audio is their own spoken words, as termhub transcribed them: it backs an order like typed text, and the tab is shown it marked as transcribed audio. ${RELAY(ref)}`;
}

/** The line for an earlier audio message whose transcript only became ready now (TER-1308): its ref
 *  was held back until the tab could be shown the final text. */
export function lateMessageRefLine(messageId: string): string {
  const ref = `message:${messageId}`;
  return `[termhub] The transcript below completes the person's audio message ${ref}: their own spoken words, as termhub transcribed them; it backs an order like typed text. ${RELAY(ref)}`;
}

/** What a run's attachments add to its ref lines: its own rows, as the run text read them, and an earlier
 *  message's transcripts delivered late. */
export interface RefFiles {
  rows?: readonly Spoken[];
  late?: readonly (Spoken & Pick<AttachmentRow, 'message_id'>)[];
}

/** `runText` with the message's ref line first, then its origin line (TER-1088, `originLine`), or as
 *  it is when there is neither. Only the person's message gets either; a late transcript's line goes to
 *  whatever run delivers it (a wake), since it names the earlier message, not this one. */
export function withMessageRef(runText: string, messageId: string, text: string, typed: boolean | undefined, origin?: string | null, files?: RefFiles): string {
  const own = typed ? [messageRefLine(messageId, text, files?.rows ?? []), origin ?? null] : [];
  const lateIds = [...new Set(spokenTranscripts(files?.late ?? []).flatMap((r) => (r.message_id ? [r.message_id] : [])))];
  const lines = [...lateIds.map(lateMessageRefLine), ...own].filter((l): l is string => !!l);
  return lines.length > 0 ? `${lines.join('\n')}\n\n${runText}` : runText;
}
