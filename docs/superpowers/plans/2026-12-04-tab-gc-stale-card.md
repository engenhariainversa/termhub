# Plan: tab collector and tabs at rest with their card in doing (TER-1232)

Spec: `docs/superpowers/specs/2026-11-11-agent-tab-gc-design.md`, addendum "TER-1232". One PR.

1. **Config** (`monitor/tab-gc/config.ts`): `stale_card_hours` (24, 2–720) and `close_stale_card` (false) at
   the three levels, resolved like the numbers; `TAB_GC_FIELDS`, `hasTabGcPatch`. Tests: defaults, resolution,
   malformed values.
2. **Classification** (`classify.ts`): rule 8 split into `card_in_progress` / `card_stale` (keep, or candidate
   with `close_stale_card`); a card in an "aguardando" column does not hold its tab (`cardWaiting`). Table and
   edge tests.
3. **Sweep and repository**: `GcTab.task.waiting` from the card's column; sweep passes it; tests for warn →
   collect of a stale tab with the opt-in, and for an "aguardando" card. Feed reason text `card_stale`.
4. **Health** `tab_stale_card`: schema (24 h default), light concierge signal, snapshot ref of the card in
   Fazendo (none when the project collects them), texts and concierge hint, web Setup row and type, catalogs.
5. **`set_tab_gc`** MCP tool (`control/tab-gc.ts`): read or patch the project level; chat gate read/write;
   confirmation card sentence. Setup PUT keeps a stored `tab_gc`.
6. **Kill tree**: `buildKillSessionTreeScript` in machine-ops (real tmux test on a private socket), protocol
   `tmux.kill` `tree`/`reaped`, agent handler (0.41.0), `killTmuxSession(…, { tree })` for local/ssh, used by
   `close_tab` and the tab's DELETE for agent tabs.
7. Docs: parity table, lesson on processes outliving a tab; typecheck and tests in `node:22`; PR; card to
   "Esperando validação" with the steps.
