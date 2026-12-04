# Codex without approvals per project, and WhatsApp from agent tabs (TER-1231)

Asked by the maintainer from a Codex tab of another project: "approve the next cards automatically" had no
answer (the tab MCP cannot change approvals) and the tab had no way to send a WhatsApp message.

## 1. "Codex roda sem pedir permissão" (project Setup → Contas de IA e modelo)

- New field `ai.codex_auto_approve` (boolean, default `false`) in the project's `ai` block (`setup/schema.ts`).
- On, every Codex line termhub types for the project gets `-a never -s workspace-write`
  (`--ask-for-approval never --sandbox workspace-write`): no approval prompt, writes limited to the
  workspace, failures go back to the model. Checked against codex-cli 0.159.3, where `--full-auto` no
  longer exists; `-a` and `-s` exist in every release termhub supports, also on `codex resume`.
  Applies to `start_agent`, "Iniciar sessão" in a tab (`startTabAgent`) and the resume line after an exit
  (`codex resume --last`). A tab already open keeps the mode it started with: the chat can type
  `/approvals` into it with `on_behalf_of`, as for any other relayed order.
- Turning it on is the person's: a confirmation dialog in the web Setup and in the app; through MCP,
  `set_project_ai_setup` (`codex_auto_approve`) is already a card on the concierge's token and refused
  to agent tabs. A save from an app that predates the field keeps the saved value.
- The agent in a tab never gets a tool to approve its own cards or change the mode.

## 2. `send_whatsapp` and `list_whatsapp_groups` in the tab MCP (`termhub_tab`)

- Both join `TAB_TOKEN_TOOLS`. `list_whatsapp_groups` is a read. `send_whatsapp` keeps scope
  `terminals` for every other token; a tab token (scopes `read`/`memory`) may call it because the call
  always goes through the chat's gate (`applyTabGate`), never unmediated.
- The gate runs as if the call came from the project's chat: the project's latest active conversation
  of the owner (opened when there is none). Same rules as the chat (TER-1201, TER-1228):
  - without authorization, a card in that conversation, born injected (the concierge is never told to
    repeat a call it did not make). Approving it makes the server send the message
    (`chat.onApproved('send_whatsapp')`, only for keys `tab-whatsapp:`); the tab is told the card is waiting
    and not to repeat the call;
  - no card with the person's standing switch (Configurações → WhatsApp) or `on_behalf_of` refs of the
    person's own message, at most 24 h old, from a conversation of the tab's project. Claude tabs see the
    refs in the termhub origin note of a relayed order (the note now carries them); Codex gets no origin
    note yet (TER-952), so from Codex it is the switch or a card;
  - the same hourly budget (`WHATSAPP_WITHOUT_CARD_BUDGET`), shared with the chat, and each send is a
    `chat_actions` row of the conversation (the security trail), with the tab on it.
- A tab running automatic work is refused (`NOT_FOR_AUTOMATION`): an unattended run reads untrusted card
  and ticket text, and the person's "send without confirmation" switch would let it message anyone.

## Impact on other users

- Codex mode: nothing changes unless a person turns the option on in a project (opt-in per project).
- WhatsApp from tabs: only for people with the WhatsApp feature on and configured. A tab can now ask; the
  default is a card the person approves, as in the chat. Their existing "send without confirmation"
  switches now also cover tabs of their projects (same hourly budget); said in the Settings copy.

## CLIs covered

Claude Code ✅ · Codex ✅ (no origin note, so no `on_behalf_of` from Codex: TER-952) · Cursor ❌ (termhub
does not start it and its tabs have no tab MCP: TER-1125) · Gemini ❌ (same: TER-1124). The Codex option
is Codex's by nature; Claude tabs already have their permission modes.

## Plan

1. Schema + route keep-on-omit + `launchLine` flags + call sites; tests in `agents.test.ts`.
2. `set_project_ai_setup`/`get_project_ai_setup` field, card phrase.
3. Tab MCP: allowlist, scope exception, `applyTabGate`, approval hook, origin-note refs; tests.
4. Web card toggle + confirm dialog; app screen toggle + confirm; mobile-api schema; i18n catalogs.
5. `docs/agent-cli-parity.md`; typecheck/build/tests in `node:22`; PR.
