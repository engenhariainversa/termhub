# Landing storytelling by profile — implementation plan

> Executed inline in the session that wrote it (TER-1334). Steps use checkboxes.

**Goal:** turn the termhub.dev home page into a story in chapters whose order follows the reader's answer to
"Como você vai usar o termhub?", with the content updated to what shipped, and prerender the default story.

**Spec:** `docs/superpowers/specs/2026-12-12-landing-storytelling-design.md`

**Architecture:** `src/story/` holds the path model (`path.ts`, pure, tested), the copy (`copy.ts`, pt/en/es),
the chapter visuals (`visuals.tsx`), the chapter layout (`Chapter.tsx`), the opening question (`Opening.tsx`),
the sticky path chip and rail (`PathNav.tsx`) and the orchestrator (`Story.tsx`). `App.tsx` keeps the header,
hero, comparison, FAQ and footer, and renders `<Story>`. `src/prerender.tsx` renders the default story in pt;
`scripts/prerender.mjs` injects it into `dist/index.html` after the Vite build.

## Global constraints

- No new dependency; React 19, Tailwind 3 tokens from `tailwind.config.js`; no `max-w-*` cap on the page beyond the existing `max-w-page`.
- pt, en and es for every string; the landing's own dictionaries, not `t()`.
- URL params: `perfil=individual|empresa`, `agente=claude|codex|cursor|gemini|outro`, `time=<TEAM_SIZES>`; `lang` kept.
- No claim beyond `docs/agent-cli-parity.md` and the board: runs API and CarPlay left out; organizations, portal, triage and dashboard tagged "Acesso antecipado"; automatic runs "hoje com o Claude Code".
- `prefers-reduced-motion`: no crossfade, no smooth scroll. Keyboard: real buttons and links, focus to the chapter heading after a choice.
- Analytics only through `track()` (consent-gated): `story_path`, `story_agent`, `story_team`, `story_chapter`.
- Old anchors `#recursos`, `#agentes`, `#como-funciona`, `#comparar`, `#cloud`, `#faq` keep resolving on the default and individual paths.

## Tasks

### Task 1: path model
- [x] `src/story/path.ts`: `StoryPath`, `ChapterId`, `Agent`, `PATHS`, `parseStoryParams(search)`, `storySearch(search, patch)`.
- [x] `src/story/path.test.ts`: parsing, fallbacks, unknown values ignored, `lang` kept, every path lists known chapters, default ends with the teams chapter before the ending.

### Task 2: copy
- [x] `src/story/copy.ts`: opening, chip, rail, every chapter (kicker, title, lead, steps, tags), endings, in pt/en/es; the empresa ticket flow and organization items reuse `ENTERPRISE_COPY`.
- [x] Test: every chapter of every path has copy in the 3 languages with the same number of steps.
- [x] `i18n.ts`: hero title/lead, nav, 4 new FAQ items (pt/en/es); `index.html` FAQPage JSON-LD mirrors the pt FAQ.

### Task 3: visuals and chapter layout
- [x] Export the carousel panels; `TerminalPanel` takes the chosen agent.
- [x] `visuals.tsx`: tree, agent states, chat, phone, board, memory, ticket flow, network; each takes `step`.
- [x] `Chapter.tsx`: text steps + sticky visual on desktop (active step by IntersectionObserver), visual above text on phones, `grid` variant.

### Task 4: opening, chip, rail, story
- [x] `Opening.tsx`, `PathNav.tsx`, `Story.tsx`; URL sync with `history.replaceState`; analytics events; anchors.
- [x] `App.tsx`: hero with the opening, `<Story>`, comparison on individual/default, FAQ everywhere.
- [x] `/enterprise` contact form preselects `?time=`.

### Task 5: prerender
- [x] `src/prerender.tsx` + `scripts/prerender.mjs`; `build` script runs them; `<noscript>` style shows `.reveal` content.
- [x] Test: the prerendered HTML holds every default-path chapter heading.

### Task 6: verify and ship
- [x] Typecheck, tests and build of the three apps in `node:22`.
- [x] Playwright screenshots 1440 and 390, both paths, no horizontal scroll at 360; Lighthouse.
- [x] PR with screenshots; share them in the project chat; wait for Pedro's ok before merging.
