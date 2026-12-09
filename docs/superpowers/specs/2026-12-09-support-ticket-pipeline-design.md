# Support tickets: severity triage and automatic fix (TER-1249)

Status: part 3 of the epic TER-1234. Builds on the organizations (TER-1247, `2026-12-07-organizations-design.md`)
and the portal (TER-1248, `2026-12-09-support-portal-design.md`), and plugs into the hooks the portal left.
Decisions: memory `note:1lbz8gkb6fie`. Ships dark behind the `organizations` flag. The dashboard and the approval
(TER-1250) are **not** built here; this spec leaves the hooks they plug into.

## What happens to a ticket

1. The portal creates the bug card and the ticket (TER-1248), answers the person, then calls
   `SupportHooks.onTicketCreated`. The pipeline queues the triage there and returns at once: a slow or failing
   triage never holds the portal's answer nor loses a ticket.
2. **Triage**: the severity (`low`, `medium`, `critical`) and a short justification, in the project owner's
   language (see "Classifier").
3. The **action** comes from the organization's rules for that severity (see "Rules"):
   - `auto`: the card is tagged for automatic work ("automático") and goes as far as the project's autonomy
     level lets it (PR, merge, deploy, release) — the default for `low`;
   - `pr`: tagged as well, but its PR is never merged by termhub until the ticket is approved — the default for
     `medium` and `critical`;
   - `manual`: not tagged; a person takes the card.
4. The card's description gets a triage block (severity, justification, what happens next), so the agent that
   takes it knows; for `pr` it says to open the PR, report it and stop.
5. The ticket row keeps `severity`, `severity_reason`, `triage_source` (`ai` | `rules`), `triage_action` and
   `triaged_at`. The portal already returns `severity`.

A project with automatic work off keeps the tagged card waiting ("Trabalho automático desligado no projeto"),
as for any tagged card; a project whose automation types leave `bug` out shows "Tipo não permitido". Nothing
here turns a project's automation on or raises its level.

## Classifier

- **AI**: one headless run of the runs service (TER-1176) on the ticket's project, as its owner, read-only
  (`read`: the agent may look at the project folder), class `fast`, 3 min timeout. It goes through the same
  routing as the runs API: the project Setup's Claude Code and Codex accounts, on the owner's machines, and
  `usableIn` keeps an account exclusive to another organization out — so an organization project uses the
  organization's accounts. The run is token-less (`token_id` null) and does not count against the API limits; the
  portal's 20 tickets per person per hour bound it. It shows in the owner's runs like any other.
- The prompt gives the definitions of the three levels, the admin's extra criteria, the ticket's title,
  description and attachment names (never their content), fenced as data, and asks for one JSON object
  `{"severity": "...", "reason": "..."}`.
- **Rules floor**: a few fixed patterns (production down, data loss, security, payments, every user affected)
  mark a ticket at least `critical`. The AI's answer never goes below the floor, so a ticket written to talk
  the model into `low` cannot skip the approval when it names one of those.
- **Fallback** (no account or machine available, run failed, answer not parseable): the rules alone — the
  floor, cosmetic words (`typo`, text, color, alignment…) give `low`, anything else `medium`. `triage_source`
  says `rules` and the justification says the AI was not available.
- **Retry**: a ticket still untriaged 5 min after it was opened (a restart in the middle) is triaged again by a
  sweep every 5 min, for 24 h; the card is never tagged before its triage is written.

## Rules (`organizations.support_rules`, admin-editable)

```json
{ "actions": { "low": "auto", "medium": "pr", "critical": "pr" }, "guidance": "" }
```

Null means the defaults above. `GET/PUT /api/orgs/:id/support-rules` (PUT needs `manage_rules`: admins);
`guidance` (up to 2000 characters) is added to the classifier's prompt as the organization's own criteria.
Audited as `organization.support_rules`. In the web: Configurações → Organizações → the organization → "Triagem
dos chamados" (admins edit, everyone else reads), and the onboarding's Governance step shows the current rules.
A change applies to the next tickets; one already triaged keeps the action it got.

## Holding the merge (`support/hold.ts`)

`ticketMergeHold(repos, taskId)` is the one place that says whether a card's PR waits for the ticket's approval:
a ticket whose `triage_action` is `pr`. The merge executor asks it right before it would merge or ask the
owner (green CI, the no-CI path), and when held it only notes the new wait `merge_ticket_approval` ("Chamado de
gravidade média ou crítica: o merge espera a aprovação do chamado") — no chat approval card, since approving a
ticket belongs to the organization's approvers. Conflicts and red CI are still fixed as usual, so the PR is
ready when someone approves it. A person can still merge it on GitHub; the follower then treats it as any merge.

## Hooks for TER-1250 (dashboard and approval)

- `support/hold.ts` — add the approval there (e.g. an `approved_at` column): once approved the hold is lifted
  and the next merge pass merges within the project's level; a refusal closes the PR and the card.
- `support/status.ts` — `awaiting_approval` (`triage_action = 'pr'`, PR open) and `refused`.
- `repos.supportTickets.setTriage` / the triage columns — what the dashboard lists (severity, justification,
  source).
- `support/triage.ts` `triageTicket` — a "classify again" button would call it.
- `severity_reason` is for the approvers and the board, never for the portal: the classifier reads the project
  folder and the ticket's text may try to steer what it writes, so the person who opened the ticket sees the
  severity and the status only. The portal's API returns `severity` and nothing else of the triage.

**CLIs covered:** Claude Code ✅ · Codex ✅ · Cursor ❌ · Gemini ❌ for the classifier: the runs service starts only
Claude Code and Codex (the CLIs with a headless JSON mode termhub drives); with neither, the ticket is classified
by the rules alone (see Fallback), so it still gets a severity. The fix itself is the existing automatic work,
whose coverage is in `docs/agent-cli-parity.md`; the runs service's Cursor and Gemini support is card TER-1184.

## Impact on other users

None while `organizations` is off (the default): no ticket exists, so nothing is triaged or held. With it on,
only projects of an organization with "Recebe chamados" get triaged tickets: their cards are tagged for
automatic work (opt-in per organization through the rules: `manual` for every severity keeps them untagged), and
a run on the owner's account classifies each ticket. Personal projects and cards that did not come from a
ticket never hit the merge hold.
