-- TER-1222: Claude Code's next-prompt suggestion no longer opens a card in the chat ("«aba» sugere:"); the
-- concierge already sums up what the tabs are doing. The cards already stored, open or closed, go away.
-- Only those: a Codex reply card (`agent` set) and a resume card (`exited`) are `suggestion` rows too and stay.
-- Backward compatible: the previous release reads these rows only through lists that tolerate their absence,
-- and a send of one that is gone answers 404, which every client already handles.
DELETE FROM "tab_questions"
WHERE "kind" = 'suggestion'
  AND COALESCE("payload"->>'agent', '') = ''
  AND COALESCE("payload"->>'exited', '') <> 'true';
