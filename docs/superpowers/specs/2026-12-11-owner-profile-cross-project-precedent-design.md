# Memory across projects: lost card answers and a new project's first questions (TER-1318)

## Problem

Pedro, 2026-12-11: every new project asks the same basic questions again (stack, deploy, merge, PR
format, language, tone, company data), although the vector memory exists to avoid exactly that. On the
EI project the chat also said the answer he gave to the rebrand card's 4 questions "was lost before
being recorded", so the tab sat waiting and the chat asked again.

## Part 1: the lost answer (fixed)

**What happened** (production database and app log, ids only):

- `tab_questions` `ayab83z2a3x7`: a `choice` with 4 questions (Tema, ® ou ™, Copy no CMS, Mascote), opened
  22:23:24, closed 22:24:14 as `answered_in_tab`, with no `answer`, no `answered_by` and no
  `chat_decisions` row.
- 22:24:14: `POST /api/chat/tab-questions/ayab83z2a3x7/answer` → 409, with no
  `tab question not recognised on screen` line, so no dialog footer was seen.
- The tab was on Claude Code 2.1.346, which writes its footers in lower case
  (`… · enter to select · esc to cancel`). `dialogFooterVisible` compared `Esc to cancel` with the case,
  so the server took the dialog for gone, closed the card as stale, typed nothing, and threw away the
  person's choice. The same is true of every question **and permission** card answered on 2.1.346.

**Fix:**

1. The footer check ignores case (`permission-dialog.ts`). The monitor's modal-dialog detector
   (`cli-dialogs.ts`) takes the lower-case hint after a `·` and `Type something else`.
2. A click on a card the tab has moved past still records the choice as a decision (trust `person`,
   `recordDecisions`). Nothing is typed: the card answers 409 as before, but the memory keeps what the
   person chose, so the chat can use it instead of asking again.
3. Tests on real 2.1.346 captures (`fixtures/tab-questions/screen-*-2.1.346.txt`); lesson
   `docs/lessons/2026-12-11-lowercase-dialog-footer-drops-card-answers.md`.

## Part 2: a new project starts from zero

**What the data shows** (production, 2026-12-11, counts only):

- A card's answer is already account-wide: all 304 `chat_decisions` rows have `scope = 'user'` (the
  column's default since TER-1014), so a new project's card does find them. They rarely match, though:
  on the last 40 `choice` cards the best precedent scored 0.52 to 0.70, under the person's threshold.
  Agents ask project-specific questions on cards.
- The basic answers live elsewhere: what the person tells the chat is recorded as **notes**
  (`record_decision`), and 437 of them are scoped to their project (337 written by the person). A note
  scoped to another project does not hold in a new one, so the card's memory suggestion (`recallFor`)
  never read it, while `search_memory` already does in a project with little history (TER-1169: fewer
  than 10 of the person's decisions and notes, `THIN_PROJECT_HISTORY`, setting "Usar o que já decidi em
  outros projetos").
- "Responder sozinho" (`chat_autodecide`) is off for the person, so a card is never answered alone today;
  a pre-selected suggestion is what reaches them.

### Minimal version (this PR): suggestion pre-selected from another project

- `recallFor`, in a project with little history and with the setting on (`crossProjectRecall`, the same
  rule as TER-1169, now shared in `memory/thin-project.ts`), also reads the person's decisions and notes
  of their other projects: trust `person` decisions, current notes, never expired, never another
  conversation's, only projects of the same organization group (TER-1247). A question takes one of those
  only when it has no precedent of its own project at or above the person's low threshold.
- The card already cites it: "Sugestão da memória: você respondeu «X» a «pergunta» em <outro projeto>,
  <data>" (or "uma anotação diz «X» …" for a note).
- **Never sent alone.** `maybeScheduleRepeat` requires every cited precedent to hold on the card
  (`holdsAt`); a decision or note scoped to another project does not, so there is no countdown and no
  immediate send. `answer_tab_question` with `mode: auto` already downgrades such a source to a
  suggestion (TER-1169). The person still clicks "Responder".
- Kept out of calibration (`precedent`): the thresholds measure what the countdown could send, and these
  never are.
- A project with its own history (10 or more) is unchanged.

This meets the card's criterion (b) in its "sugerida pré-marcada" form. No security rule changes: when
a tab may answer alone is exactly as before.

### Next (not in this PR, card to open)

1. **Owner profile = notes and decisions scoped `user`.** On a card answered with a suggestion from
   another project's note, offer "Vale para todos os projetos" next to "Responder": one click records it
   with scope `user`, which then holds everywhere and may back the countdown under the person's own
   thresholds (when they turn "Responder sozinho" on). Same offer when the chat records a rule
   (`record_decision` asks "só este projeto ou todos?"). Promotion is the person's click, never
   automatic: two projects agreeing is evidence, not consent. **Risk to describe in that PR:** a `user`
   note answers cards in every project, including ones where the old answer is wrong; the blocklist
   (deploys, pushes, merges, deletions) and the countdown in focus stay.
2. Memória screen (web and app): a "Perfil" filter listing the `user` decisions and notes, editable.
3. `create_project` and the new-project form offer `inherit_rules_from` by default (the most recently used
   project of the same group), still one checkbox away from off.
4. Agent tabs consult the profile before asking (`termhub_tab.search_memory` already returns `user`
   notes); the tab prompt says so.

## Impact on other users

Anyone whose project has fewer than 10 of their own decisions and notes now sees question cards
pre-selected from what they answered or told the chat in their other projects (same organization
group), citing the project. On by default, through the existing per-user setting "Usar o que já decidi em outros
projetos" (TER-1169), which turns it off. Nothing is answered without a click. The footer fix restores
answering cards from the chat for everyone on Claude Code 2.1.346 or later, and keeps a stale card's
choice in that person's own memory.

**CLIs covered:** Claude Code ✅ · Codex ✅ (its `choice` cards go through the same `recallFor`; its
dialog footers were already compared in lower case) · Cursor ❌ (no question or permission cards: no
approval hook, `docs/agent-cli-parity.md`) · Gemini ❌ (same).

## TER-1319: the owner profile (delivered)

The "Next" items above, as built:

1. **"Vale para todos os projetos" on the card.** A suggestion item that came from another project carries
   `other_project: true`. While the person's selection still matches it, the card (web and app) shows the
   button next to "Responder": it answers, then `POST chat/tab-questions/:id/everywhere` moves the cited
   note(s) to scope `user` (decisions too, when one was scoped `project`; card decisions already are `user`).
   Only the precedents whose suggested answer is the one sent; never on its own, never from two projects
   agreeing. `record_decision` and the concierge prompt now ask "só aqui ou em todos?" when the person states
   a rule in a project without saying where it holds.
2. **Memória › Anotações › Perfil** (web and app): `GET chat/notes?scope=user` lists the notes that hold in
   every project; each note shows its scope and can be moved ("Valer para todos os projetos" / "Só neste
   projeto") or have its decision rewritten (`PATCH chat/notes/:id`; the text changes, the embedding is
   cleared and the sweeper embeds it again). The profile is the notes: card decisions are account-wide by
   default already (TER-1014) and stay on the Decisões list.
3. **Rules inherited by default.** The new-project form pre-selects the person's personal project used most
   recently (`last_terminal_at`, then the newest; never archived, never an organization's), still one click
   from "Nenhum projeto"; the organization onboarding keeps it empty. `create_project` fills the same default
   before the gate (`ToolDef.prepare`), preferring the chat's own project, so the confirmation card names
   the project the rules come from; `inherit_rules_from: null` means none and the card says so.
4. **Agents look before asking.** A freshly started agent's prompt (every CLI) ends with a line pointing at
   `search_memory` of `termhub_tab` for the owner's rules; the automatic runs' "stop and ask" line says the
   same.

**Risk.** A note scoped `user` holds in every project of its organization group: it pre-selects cards there,
enters every project's "Regras vigentes" (prompts, wakes) and, with "Responder sozinho" on, may back a
countdown under the person's thresholds — including in a project where the old answer is wrong. Mitigations:
the promotion is always a click, the card cites the source project, the Perfil filter lists everything that
holds everywhere and moves it back in one click, and the blocklist (deploys, pushes, merges, deletions) and
the countdown's focus rule are unchanged.

**Known edge.** `create_project`'s default outside a project chat is the most recently used project; if the
person uses another project's terminal between the card and its approval, the re-issued call computes a
different default and asks again (a second card, never a silent change).

**Impact on other users.** The button, the Perfil filter and the agents' reminder are new for everyone but
change nothing until clicked. The default inheritance is new default behavior for every new project (form and
`create_project`), visible and one click away from off.

**CLIs covered:** Claude Code ✅ · Codex ✅ (its choice cards use the same suggestion and button; the reminder
is in its first prompt) · Cursor ❌ (no question cards and `start_agent` does not start it, `docs/agent-cli-parity.md`) · Gemini ❌ (same).
