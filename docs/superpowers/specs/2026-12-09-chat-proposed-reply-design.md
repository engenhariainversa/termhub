# Chat: a proposed reply the person sends with one tap (TER-1309)

## Problem

A tab only takes an order relayed by the chat as the person's when `send_input` carries `on_behalf_of`
with the ref of a message the person sent. When the order needs wording the person did not type (they
spoke it, or they asked the concierge to write it), the concierge today answers with a ```draft fence;
the person copies it, pastes it in the composer and sends it, and only then does the tab go on. On a
phone that is three steps for what should be one tap.

Real case (2026-12-10): Pedro asked by voice for the Chrome tab on hulk to open LinkedIn and answer a
recruiter. The tab refused the relayed order as the assistant's words; the draft → copy → paste → send
round trip unblocked it.

## Design

**A ```reply fence.** Like ```draft (TER-1159), but for text the person sends *to the chat*, not to
somebody else. The concierge writes the proposed message, verbatim, in a ```reply fence; several fences
in one answer are alternatives (at most three, by the prompt).

**The card.** Web and app render each fence as a "Resposta sugerida" card: the text as it will be sent
(plain, never Markdown, like the person's own bubble) and a **Enviar** button. Nothing is sent without
the tap.

**The tap sends an ordinary message.** It goes through the same send path as the composer — same
route, same body, same validation — with the text exactly as shown and `reply_to_id` set to the answer
that proposed it. So the message:

- is the person's own message in the thread, quoting the answer it came from (the quote is how the
  thread shows it was sent from a proposal);
- gets the concierge's ref line (TER-1037) like any typed message, so `on_behalf_of` takes it in
  `send_input`, `send_whatsapp` and every other tool that checks refs, with no change on the server;
- is indexed as memory like any typed message.

**Sent state.** A card whose text already went out as a reply to that answer shows "Enviada" and its
button is disabled; the app also counts its optimistic row, so a double tap sends once. A failed send
leaves the card sendable again (web: an error line; app: the failed row with "Tentar de novo").

**Where it shows a button.** Only in the concierge's thread (account and project chats). Elsewhere a
reply fence (a tab's conversation, which does not send to the concierge) shows the card without the
button.

**Where the concierge learns it.** In `send_input`'s description, next to `on_behalf_of`: when an
order needs words the person did not type (they spoke it, or asked you to word it), propose the exact
text in a ```reply fence and relay it with the ref of the message the tap sends; never send your
wording as theirs. Not in the orchestrator prompt: it sits at the protocol cap (8000 characters with the
longest project prompt) with one character to spare.

## Decisions

- **No new MCP tool, no schema change.** The card suggested a `propose_reply` tool; a fence does the
  same with what exists (the draft card's renderer, the send route) and keeps the proposal in the answer
  where the person reads it. No marker column either: the quote of the proposing answer already shows
  where the message came from, and the tab must take the tap as the person's own words — that is the
  point — so it is not told otherwise.
- **Complementary to TER-1308** (a voice message backs `on_behalf_of`): when a voice order is clear,
  1308 lets it through as is; this card covers wording the person wants written for them. No file is
  shared with that branch.

## Impact on other users

Every concierge user may now see "Resposta sugerida" cards with a button; it is default behaviour (no
flag), like the "Mensagem pronta" card. Nothing is sent without a tap, and the message sent is an
ordinary one the person can see, quote and delete.

**CLIs covered:** Claude Code ✅ · Codex ✅ · Cursor ✅ · Gemini ✅ — the tap produces a chat message
ref; relaying it with `on_behalf_of` works for any tab's CLI. The concierge itself runs on Claude Code.

## Tests

- `isReplyFence` / the reply text (mobile-api).
- Web: decoration of a reply fence (text, button, escaping), the sent mark, the click sending the exact
  text with `reply_to_id`.
- App: the card's tap calls the send with the text; sent and no-sender states.
- Server: `send_input`'s description carries the rule.
