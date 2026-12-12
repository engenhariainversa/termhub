# Landing termhub.dev as an interactive story, by profile (TER-1334)

Status: draft for review · 2026-12-12

## Why

The home page of termhub.dev is a list of blocks (hero carousel, 9 feature tiles, agents, how it works,
comparison, Cloud, FAQ) last refreshed before most of what shipped since October: the concierge chat with
voice messages and one-tap replies, watches, WhatsApp notices, the agentic board, memory and the owner
profile, worktree collection, organizations, the support portal with triage and automatic fixes, the
approval dashboard. It also speaks to one reader only, the solo developer, while /enterprise speaks to
companies on a separate page nobody reaches from the story.

The page becomes a story told in chapters, and the first thing it does is ask who is reading.

## Survey of the current page

| Block today | Fate |
|---|---|
| Hero + `HeroCarousel` (Terminal, Hardware, Simulador iOS, Kanban) | Hero keeps the headline, gains the profile question; the carousel panels become the visuals of chapters 1 and 5 |
| `features` (9 tiles) | Split across chapters; nothing deleted, copy refreshed |
| `numbers` | Moves into chapter 1 |
| `agents` | Chapter 2 |
| `how` (3 steps + stack) | Chapter "Comece" of the individual path |
| `compare` table | Kept after the chapters, individual path only (default included) |
| `cloud` + waitlist form | Ending of the individual path |
| `faq` | Kept for every path, 4 new questions; the FAQPage JSON-LD in `index.html` follows the pt copy |
| `cta` | Becomes the per-path ending |

Shipped since the last refresh and missing from the page (claims checked against the board and
`docs/agent-cli-parity.md`): concierge chat with voice and audio messages, proposed reply sent with one
tap, watches that come back to you, notices on WhatsApp, permission cards that show what they approve,
agentic board (card → agent in its own branch → PR → CI fixed → merge/deploy by autonomy level, hard lock
on automatic runs), worktree and tab collectors, health watcher, memory of your decisions and the owner
profile shared across projects, app with approvals by PIN and push, organizations, support portal,
severity triage and automatic fixes, approval dashboard (web and app).

Left out on purpose: the runs API (behind `runs_api`, off for everyone) and CarPlay (spike only).
Organizations, portal, triage and dashboard keep the "Acesso antecipado" tag, as on /enterprise.
Automatic runs say "hoje com o Claude Code" (parity table: Codex, Cursor and Gemini missing, TER-1129).

## The opening question

Right under the headline, a card instead of the two CTA buttons:

> **Como você vai usar o termhub?**
> [ Sozinho, nas minhas máquinas ] [ Com o meu time / empresa ] · ver tudo

- Choosing scrolls to chapter 1 of that path and writes `?perfil=individual|empresa` to the URL
  (`history.replaceState`, keeps `?lang=`). "ver tudo" (and no answer at all) is the default story.
- A second, optional question appears inline after the first, and only changes examples, never content:
  - individual: "Qual agente você usa?" Claude Code · Codex · Cursor · Gemini · outro → the agent named
    in the terminal mock, the chat examples and the first chip of chapter 2 (`?agente=codex`).
  - empresa: "Quantas pessoas no time?" (the `TEAM_SIZES` of /enterprise) → carried to the contact form
    (`/enterprise/?time=11-50#contato`, the form preselects it).
- A sticky chip under the header — "Caminho: Sozinho · trocar" — switches path at any time, from any
  chapter, and a progress rail shows the chapters of the current path (desktop: dots on the right; phone:
  a thin bar plus the chapter name in the chip).
- No LLM at runtime. An AI version of the opening (free text → path) is phase 2, its own card.

## The two stories

Every chapter exists once, as a component with its copy and its visual; a path is an ordered list of
chapter ids plus per-chapter emphasis (which lines lead). Same content in the DOM for every path: only the
order, the lead lines and the ending change.

### Individual — "seus agentes trabalham, você acompanha de onde estiver"

1. **Terminais que não morrem** — tmux per tab, machines › projects › tabs, hardware, iOS simulator,
   the 3 numbers. Visual: terminal + hardware panels.
2. **Qualquer agente, e você sabe quando ele precisa de você** — CLI chips (the chosen one first), the
   orange dot, question and permission cards, the home "esperando você". Visual: tabs with states.
3. **Um chat que opera suas máquinas** — ask what is running, open a tab, answer an agent; confirmation
   card per action; voice/audio messages; the proposed reply sent with one tap; watches that come back
   when the agent finishes. Visual: chat with a confirmation card and a reply button.
4. **No bolso** — iOS/Android app: answer questions, approve with PIN, push, WhatsApp notices. Visual:
   phone with a question card.
5. **Cards que viram PRs** — agentic board: a card becomes an agent in its own branch, opens the PR, fixes
   red CI, merges by the project's autonomy level; hard lock; worktrees collected. Visual: kanban panel
   with a card moving and its PR/CI chip.
6. **Ele lembra o que você decidiu** — memory of your answers, owner profile across projects, agents look
   it up before asking; MCP to drive everything from your own Claude Code.
7. **Comece** — the 3 steps (Docker / connect machine / open a terminal) + stack, then the comparison.
8. **Ending** — termhub Cloud beta waitlist (form inline) + "Instalar" (self-host) + link "Usa com o time?
   → caminho empresa".

### Empresa — "do chamado do colaborador ao deploy, com quem aprova no controle"

1. **Do chamado ao deploy** — the 5-step ticket flow of /enterprise (portal → triage → agent fixes → low
   goes alone, medium/critical wait → approver decides), each step with its status tag. Visual: a ticket
   travelling through the steps.
2. **Quem aprova decide, até do celular** — dashboard on web and app, approve with PIN, push when a ticket
   waits, refusal reason back to the collaborator. Visual: phone with the approval card.
3. **Autonomia por projeto, com trava** — the agentic board with autonomy levels (PR, merge, deploy), hard
   lock on automatic runs, health watcher that tells when work stalls. Visual: kanban panel.
4. **Organizações com governança** — domains, 3 roles, AI and GitHub accounts exclusive to the org, isolated
   memory. Visual: role cards.
5. **Nas suas máquinas, aprovado pelo TI** — outbound 443 only, no open port, closed list of operations,
   self-host (MIT); link to /security. Visual: the 3-node diagram of /security, simplified.
6. **O dia a dia do time** — chapters 1–3 of the individual story, condensed to one screen: terminals,
   any CLI, the chat.
7. **Ending** — "Falar com a gente" → `/enterprise/?time=…#contato`, "Segurança para o time de TI" →
   /security/, link "Vai usar sozinho? → caminho individual".

### Default ("ver tudo" or no answer)

The individual story, with one extra chapter "Para times e empresas" (a condensed empresa chapter 1 with
a link to switch path) before the ending. This is what crawlers and anyone who never answers see.

FAQ closes every path; new questions: "O que o chat faz e o que ele nunca faz sem mim?", "Posso deixar o
agente trabalhar sozinho?", "Tem app no celular?", "O termhub serve para a minha empresa?".

## Wireframes

Desktop (≥ 1024 px):

```
┌ header: logo · Capítulos · Empresas · Segurança · GitHub ······ PT EN ES [Entrar no app] ┐
│ [Caminho: Sozinho · trocar]                                         (sticky, after hero) │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ self-hosted · open source · MIT                     ┌────────────────────────────────┐   │
│ Os terminais e os agentes das suas                  │  HeroCarousel (as today)        │   │
│ máquinas, no navegador e no bolso.                  │                                 │   │
│ lead…                                               │                                 │   │
│ ┌ Como você vai usar o termhub? ────────────┐       │                                 │   │
│ │ [ Sozinho, nas minhas máquinas ]           │       └────────────────────────────────┘   │
│ │ [ Com o meu time / empresa ]   · ver tudo  │                                            │
│ └────────────────────────────────────────────┘                                            │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ 01 · Terminais que não morrem                │ ┌ sticky visual ─────────────────┐   ●  │
│ texto curto                                  │ │ muda conforme o passo ativo     │   ○  │
│  ▸ passo a (ativo)                           │ │                                 │   ○  │
│  ▸ passo b                                   │ └─────────────────────────────────┘   ○  │
│  ▸ passo c                                   │                                       ○  │
├──────────────────────────────────────────────┴───────────────────────────── rail ─────┤
│ 02 · …  (alternates text left / visual right)                                           │
│ …                                                                                        │
│ ending (per path) · FAQ · footer                                                         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

Phone (≤ 640 px): one column, no horizontal scroll.

```
┌ logo ········ PT [Entrar] ┐
│ headline                  │
│ lead                      │
│ ┌ Como você vai usar… ──┐ │
│ │ [ Sozinho ]            │ │
│ │ [ Time / empresa ]     │ │
│ │ ver tudo               │ │
│ └────────────────────────┘ │
│ carousel                   │
├────────────────────────────┤
│ [Sozinho · trocar] ▂▂▂░░░  │ ← sticky chip + progress bar
│ 01 · Terminais…            │
│ ┌ visual (static) ───────┐ │
│ └────────────────────────┘ │
│ passos (stacked)           │
│ 02 · …                     │
└────────────────────────────┘
```

On the phone the visual of each chapter sits above its text and does not stick; steps are plain stacked
items.

## Behaviour and constraints

- **Reading order and SEO.** Chapters are plain `<section>`s with `<h2>`, rendered for every path; the
  path only reorders them and picks lead lines. The page is client-rendered today (empty `#root`); the
  build also prerenders the default story in pt into `index.html` (`react-dom/server` in a small Vite
  step), and `main.tsx` mounts over it with `createRoot`, so crawlers and no-JS readers get the full text.
- **Motion.** Steps fade in with the existing `useReveal`; the sticky visual crossfades between steps.
  With `prefers-reduced-motion: reduce`: no crossfade, no smooth scroll, visuals static.
- **Keyboard.** The question is two real buttons and a link; the chip opens a small menu of buttons; the
  rail dots are links to `#capitulo-…` anchors with labels; focus moves to the chapter heading after a
  choice.
- **i18n.** pt, en and es in `src/story/copy.ts` (like `src/enterprise/copy.ts`); the existing `i18n.ts`
  keys that the chapters reuse stay where they are.
- **Analytics** (only after consent, as today): `story_path` `{ path, source: question | url | switch }`,
  `story_agent` `{ agent }`, `story_team` `{ size }`, `story_chapter` `{ path, chapter }` once per chapter
  reached.
- **Performance.** No new dependency; visuals are HTML/CSS like the carousel; one IntersectionObserver for
  the active step. Lighthouse on the PR (mobile and desktop).
- **Visual identity.** Same tokens, fonts, cards, buttons and dark canvas; nothing new in `tailwind.config.js`
  beyond what the rail needs.
- **/enterprise.** Stays as it is, plus: the contact form preselects `?time=` and gets an `id="contato"`
  anchor if it lacks one.

## Testing

- Vitest: path resolution (`?perfil=`, `?agente=`, `?time=` parsing and fallbacks), path definitions (each
  path lists only existing chapters, every chapter has copy in the 3 languages), the prerender output
  contains every chapter heading.
- Typecheck + `npm run build -w @termhub/landing` in `node:22`.
- Playwright screenshots on jarvis (the harness of `web-layout-harness-playwright`): desktop 1440 and
  phone 390, individual and empresa paths, plus a no-horizontal-scroll check at 360 px. Screenshots go in
  the PR.

## Impact on other users

Every visitor of termhub.dev sees the new home page (default, no setting: it is the public site). Old
anchors (`#recursos`, `#cloud`, `#faq`, `#como-funciona`, `#agentes`, `#comparar`) keep working as
aliases of the chapters that hold that content. No change to the app, the API or the mobile app.

CLIs covered: not a tab feature. The copy follows `docs/agent-cli-parity.md`: any CLI runs in a tab;
state and cards are named for Claude Code and Codex; automatic runs say Claude Code today.

## Out of scope

- The AI-driven opening (phase 2, separate card).
- Changing /enterprise, /security or the app.
- New screenshots or video of the real app (the visuals stay HTML mocks, as today).
