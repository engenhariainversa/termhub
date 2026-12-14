import type { ReactNode } from 'react';
import { ENTERPRISE_COPY } from '../enterprise/copy';
import { HardwarePanel, KanbanPanel, TERM_AMBER, TERM_GREEN, TerminalPanel } from '../HeroCarousel';
import { useLang } from '../i18n';
import { STORY_COPY } from './copy';
import type { Agent, ChapterId } from './path';

/**
 * The picture next to each chapter's text (TER-1334). HTML mocks like the hero carousel, never
 * screenshots; each takes the chapter's active step and changes what it highlights.
 */

export interface VisualProps {
  step: number;
  agent: Agent;
}

const useVis = () => {
  const { lang } = useLang();
  return { vis: STORY_COPY[lang].vis, lang };
};

const AGENT_TAB: Record<Agent, string> = { claude: 'claude', codex: 'codex', cursor: 'cursor-agent', gemini: 'gemini', outro: 'opencode' };

function Dot({ tone }: { tone: 'working' | 'waiting' | 'done' }) {
  const color = tone === 'working' ? TERM_AMBER : tone === 'waiting' ? '#f0a35e' : TERM_GREEN;
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone === 'working' ? 'animate-pulse' : ''}`} style={{ background: color }} />;
}

/** Highlight for the part of a mock the active step talks about. */
const lit = (on: boolean) => (on ? 'border-accent/70 bg-border-2/60' : 'border-border-2');

function Pane({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`flex h-full flex-col gap-2.5 p-3 md:p-5 ${className}`}>{children}</div>;
}

function Tree({ agent }: { agent: Agent }) {
  const { vis } = useVis();
  const machines = [
    { name: 'jarvis', projects: [{ name: 'meu-app', tabs: [AGENT_TAB[agent], 'server', 'logs'] }, { name: 'api', tabs: ['tests'] }] },
    { name: 'macbook', projects: [{ name: 'site', tabs: ['dev'] }] },
  ];
  return (
    <Pane>
      <p className="flex gap-6 text-caption uppercase tracking-wide text-muted">
        <span>{vis.tree.machines}</span>
        <span>›</span>
        <span>{vis.tree.projects}</span>
        <span>›</span>
        <span>{vis.tree.tabs}</span>
      </p>
      {machines.map((m) => (
        <div key={m.name} className="rounded-field border border-border-2 bg-canvas p-2.5">
          <p className="flex items-center gap-2 font-mono text-body-sm text-white">
            <Dot tone="done" /> {m.name} <span className="text-caption text-muted">{vis.tree.online}</span>
          </p>
          {m.projects.map((p) => (
            <div key={p.name} className="mt-2 pl-4">
              <p className="font-mono text-caption text-frost">{p.name}/</p>
              <div className="mt-1 flex flex-wrap gap-1.5 pl-3">
                {p.tabs.map((tab, i) => (
                  <span key={tab} className={`rounded-tint border px-2 py-0.5 font-mono text-caption ${i === 0 && m.name === 'jarvis' && p.name === 'meu-app' ? 'border-accent/70 text-white' : 'border-border-2 text-muted'}`}>
                    {tab}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
    </Pane>
  );
}

function Terminais({ step, agent }: VisualProps) {
  if (step === 1) return <Tree agent={agent} />;
  if (step === 2) return <HardwarePanel />;
  return <TerminalPanel agent={agent} />;
}

function QuestionCard({ highlight }: { highlight: boolean }) {
  const { vis } = useVis();
  return (
    <div className={`rounded-field border bg-canvas p-3 ${lit(highlight)}`}>
      <p className="text-caption text-muted">jarvis › meu-app › tab 1</p>
      <p className="mt-1 text-body-sm text-white">{vis.question.title}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {vis.question.options.map((o, i) => (
          <span key={o} className={`rounded-full border px-2.5 py-0.5 text-caption ${i === 0 ? 'border-accent text-accent' : 'border-border-2 text-frost'}`}>{o}</span>
        ))}
      </div>
      <div className="mt-2.5 flex items-center gap-2 border-t border-border-2 pt-2.5 text-caption">
        <span className="font-mono text-frost">
          {vis.question.permission}: {vis.question.permission_cmd}
        </span>
        <span className="ml-auto rounded-full bg-cta px-2.5 py-0.5 text-white">{vis.question.permission}</span>
        <span className="rounded-full border border-border-2 px-2.5 py-0.5 text-muted">{vis.question.deny}</span>
      </div>
    </div>
  );
}

function Agentes({ step, agent }: VisualProps) {
  const { vis } = useVis();
  const tabs: { name: string; tone: 'working' | 'waiting' | 'done'; label: string }[] = [
    { name: `meu-app › ${AGENT_TAB[agent]}`, tone: 'waiting', label: vis.states.waiting },
    { name: 'api › codex', tone: 'working', label: vis.states.working },
    { name: 'site › gemini', tone: 'done', label: vis.states.done },
  ];
  const clis = ['Claude Code', 'Codex', 'Cursor CLI', 'Gemini CLI', 'Copilot CLI', 'OpenCode', 'Aider'];
  return (
    <Pane>
      <div className={`flex flex-wrap gap-1.5 rounded-field border p-2 ${lit(step === 0)}`}>
        {clis.map((c) => (
          <span key={c} className="rounded-tint border border-border-2 bg-canvas px-2 py-0.5 font-mono text-caption text-frost">{c}</span>
        ))}
      </div>
      <ul className={`space-y-1.5 rounded-field border p-2 ${lit(step === 1)}`}>
        {tabs.map((tab) => (
          <li key={tab.name} className="flex items-center gap-2 font-mono text-caption text-frost">
            <Dot tone={tab.tone} /> <span className="truncate">{tab.name}</span>
            <span className="ml-auto shrink-0 text-muted">{tab.label}</span>
          </li>
        ))}
      </ul>
      <QuestionCard highlight={step === 2} />
    </Pane>
  );
}

function Bubble({ me, children, on = true }: { me?: boolean; children: ReactNode; on?: boolean }) {
  return (
    <div className={`max-w-[85%] rounded-card px-3 py-2 text-caption transition-opacity duration-300 ${me ? 'ml-auto bg-border-2 text-white' : 'border border-border-2 bg-canvas text-frost'} ${on ? 'opacity-100' : 'opacity-30'}`}>
      {children}
    </div>
  );
}

function Chat({ step }: VisualProps) {
  const { vis } = useVis();
  const c = vis.chat;
  return (
    <Pane className="justify-end">
      <Bubble me on={step === 0}>{c.ask}</Bubble>
      <Bubble on={step === 0}>{c.answer}</Bubble>
      <Bubble me on={step === 1}>
        <span className="flex items-center gap-2">
          <span aria-hidden="true">▶</span>
          <span className="flex h-3 items-end gap-[2px]" aria-hidden="true">
            {[3, 6, 9, 5, 10, 7, 4, 8, 5, 3].map((h, i) => (
              <span key={i} className="w-[2px] rounded-full bg-accent" style={{ height: `${h + 2}px` }} />
            ))}
          </span>
          <span className="text-muted">0:07</span>
        </span>
        <span className="mt-1 block text-muted">{c.voice}</span>
      </Bubble>
      <div className={`rounded-field border bg-canvas p-2.5 text-caption ${lit(step === 0 || step === 1)}`}>
        <p className="text-frost">{c.confirm}</p>
        <div className="mt-2 flex gap-2">
          <span className="rounded-full bg-cta px-2.5 py-0.5 text-white">{c.confirm_ok}</span>
          <span className="rounded-full border border-border-2 px-2.5 py-0.5 text-muted">{c.confirm_no}</span>
        </div>
      </div>
      <div className={`flex items-center gap-2 rounded-field border bg-canvas p-2.5 text-caption ${lit(step === 2)}`}>
        <span className="text-muted">{c.suggested}:</span>
        <span className="truncate text-white">{vis.question.options[0]}</span>
        <span className="ml-auto shrink-0 rounded-full bg-cta px-2.5 py-0.5 text-white">{c.send}</span>
      </div>
      <Bubble on={step === 3}>
        <span className="flex items-center gap-2"><Dot tone="working" /> {c.watch}</span>
        <span className="mt-1 flex items-center gap-2 text-white"><Dot tone="done" /> {c.watch_done}</span>
      </Bubble>
    </Pane>
  );
}

function Phone({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex h-full max-h-[340px] w-[200px] flex-col rounded-[30px] border border-border/60 bg-canvas p-2 md:w-[220px]">
      <div className="mx-auto mb-2 h-1.5 w-14 rounded-full bg-border-2" />
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-[22px] bg-surface p-2.5">{children}</div>
    </div>
  );
}

function Push({ text, on }: { text: string; on: boolean }) {
  return (
    <div className={`flex items-center gap-2 rounded-field border bg-canvas p-2 text-[11px] text-white ${lit(on)}`}>
      <img src="/favicon.svg" alt="" className="h-4 w-4" />
      <span className="leading-tight">{text}</span>
    </div>
  );
}

function Bolso({ step }: VisualProps) {
  const { vis } = useVis();
  return (
    <Pane className="items-center justify-center">
      <Phone>
        <Push text={vis.phone.push} on={step === 1} />
        <div className={`rounded-field border bg-canvas p-2 text-[11px] ${lit(step === 0)}`}>
          <p className="text-white">{vis.question.title}</p>
          <p className="mt-1 text-muted">{vis.question.options[0]}</p>
          <span className="mt-2 block rounded-full bg-cta py-1 text-center text-white">{vis.phone.approve}</span>
          <div className="mt-2 flex justify-center gap-1.5" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className={`h-1.5 w-1.5 rounded-full ${i < 2 ? 'bg-accent' : 'bg-border-2'}`} />
            ))}
          </div>
        </div>
        <div className={`mt-auto rounded-field border bg-canvas p-2 text-[11px] text-frost ${lit(step === 2)}`}>
          <span className="font-mono" style={{ color: TERM_GREEN }}>WhatsApp</span>
          <p className="mt-0.5 leading-tight">{vis.phone.whatsapp}</p>
        </div>
      </Phone>
    </Pane>
  );
}

function Board({ step }: VisualProps) {
  const { vis } = useVis();
  return (
    <div className="relative h-full">
      <KanbanPanel />
      <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center gap-1.5 rounded-field border border-border-2 bg-canvas/95 p-2 text-caption md:inset-x-5 md:bottom-5">
        <span className={`rounded-tint border px-1.5 ${step === 0 ? 'border-accent text-accent' : 'border-border-2 text-muted'}`}>⚡ {vis.board.auto}</span>
        <span className={`rounded-tint border px-1.5 font-mono ${step === 1 ? 'border-accent text-white' : 'border-border-2 text-muted'}`}>PR #42</span>
        <span className="rounded-tint border border-border-2 px-1.5 font-mono" style={{ color: step >= 1 ? TERM_GREEN : undefined }}>CI ✓</span>
        <span className={`rounded-tint border px-1.5 ${step === 1 ? 'border-accent text-white' : 'border-border-2 text-muted'}`}>{vis.board.merged}</span>
        <span className={`rounded-tint border px-1.5 ${step === 2 ? 'border-accent text-white' : 'border-border-2 text-muted'}`}>🔒 termhub-guard</span>
        {step === 3 && (
          <span className="flex w-full items-center gap-2 text-frost">
            <Dot tone="waiting" /> {vis.board.alert}
          </span>
        )}
      </div>
    </div>
  );
}

function Memoria({ step }: VisualProps) {
  const { vis } = useVis();
  return (
    <Pane>
      <p className={`rounded-field border bg-canvas px-3 py-2 font-mono text-caption text-accent ${lit(step === 0)}`}>⌕ {vis.memory.search}</p>
      {vis.memory.items.map((m, i) => {
        const global = i !== 1;
        return (
          <div key={m.q} className={`rounded-field border bg-canvas p-2.5 ${lit((step === 0 && i === 0) || (step === 1 && global))}`}>
            <p className="text-caption text-muted">{m.q}</p>
            <p className="mt-0.5 flex items-center gap-2 text-body-sm text-white">
              {m.a}
              <span className={`ml-auto rounded-tint border px-1.5 text-caption ${global ? 'border-accent/60 text-accent' : 'border-border-2 text-muted'}`}>{m.scope}</span>
            </p>
          </div>
        );
      })}
      <p className={`mt-auto rounded-field border bg-canvas px-3 py-2 font-mono text-caption text-frost ${lit(step === 2)}`}>
        mcp · termhub › list_tabs · read_screen · move_task
      </p>
    </Pane>
  );
}

function Fluxo({ step }: VisualProps) {
  const { vis, lang } = useVis();
  const steps = ENTERPRISE_COPY[lang].flow.steps;
  const severity = step >= 1 ? 1 : -1;
  return (
    <Pane>
      <div className="rounded-field border border-border-2 bg-canvas p-3">
        <p className="text-caption text-muted">#118 · {vis.ticket.app}</p>
        <p className="mt-0.5 text-body-sm text-white">{vis.ticket.title}</p>
        <div className="mt-2 flex items-center gap-1.5 text-caption">
          <span className="text-muted">{vis.ticket.severity}:</span>
          {vis.ticket.levels.map((l, i) => (
            <span key={l} className={`rounded-full border px-2 ${i === severity ? 'border-accent text-accent' : 'border-border-2 text-muted'}`}>{l}</span>
          ))}
        </div>
      </div>
      <ol className="space-y-1.5">
        {steps.map((s, i) => (
          <li key={s.title} className={`flex items-center gap-2 rounded-field border px-2.5 py-1.5 text-caption ${i === step ? 'border-accent/70 bg-border-2/60 text-white' : i < step ? 'border-border-2 text-frost' : 'border-border-2 text-muted'}`}>
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-border-2 text-accent">{i < step ? '✓' : i + 1}</span>
            <span className="truncate">{s.title}</span>
            {i === 2 && step >= 2 && <span className="ml-auto shrink-0 font-mono" style={{ color: TERM_GREEN }}>PR #118 · CI ✓</span>}
          </li>
        ))}
      </ol>
    </Pane>
  );
}

function Aprovacao({ step }: VisualProps) {
  const { vis } = useVis();
  const rows = [
    { id: '#118', title: vis.ticket.title, sev: 1 },
    { id: '#117', title: vis.ticket.others[0], sev: 0 },
    { id: '#115', title: vis.ticket.others[1], sev: 2 },
  ];
  return (
    <div className="grid h-full grid-cols-1 gap-3 p-3 md:grid-cols-[1fr_auto] md:p-5">
      <div className={`hidden rounded-field border bg-canvas p-2.5 md:block ${lit(step === 0 || step === 3)}`}>
        <p className="mb-2 text-caption uppercase tracking-wide text-muted">{vis.ticket.dashboard}</p>
        {rows.map((r) => (
          <div key={r.id} className="flex items-center gap-2 border-t border-border-2 py-1.5 text-caption">
            <span className="font-mono text-muted">{r.id}</span>
            <span className="truncate text-frost">{r.title}</span>
            <span className="ml-auto shrink-0 rounded-full border border-border-2 px-1.5 text-muted">{vis.ticket.levels[r.sev]}</span>
          </div>
        ))}
        {step === 3 && <p className="mt-2 text-caption text-muted">✕ {vis.ticket.refuse} · “…”</p>}
      </div>
      <Phone>
        <Push text={`#118 · ${vis.ticket.levels[1]} · PR #118`} on={step === 2} />
        <div className={`rounded-field border bg-canvas p-2 text-[11px] ${lit(step === 1)}`}>
          <p className="text-white">{vis.ticket.title}</p>
          <p className="mt-0.5 font-mono" style={{ color: TERM_GREEN }}>PR #118 · CI ✓</p>
          <span className="mt-2 block rounded-full bg-cta py-1 text-center text-white">{vis.ticket.approve}</span>
          <span className="mt-1 block rounded-full border border-border-2 py-1 text-center text-muted">{vis.ticket.refuse}</span>
        </div>
      </Phone>
    </div>
  );
}

function Autonomia({ step }: VisualProps) {
  const { vis } = useVis();
  return (
    <Pane>
      <div className={`flex gap-1 rounded-field border bg-canvas p-1 text-caption ${lit(step === 0)}`} role="presentation">
        {vis.board.levels.map((l, i) => (
          <span key={l} className={`flex-1 rounded-tint px-2 py-1.5 text-center ${i === 1 ? 'bg-border-2 text-white' : 'text-muted'}`}>{l}</span>
        ))}
      </div>
      <pre className={`rounded-field border bg-canvas p-3 font-mono text-[11px] leading-5 ${lit(step === 1)}`}>
        <span className="text-muted">$ git push origin main</span>
        {'\n'}
        <span style={{ color: TERM_AMBER }}>✕ termhub-guard: {vis.board.guard_push}</span>
        {'\n'}
        <span className="text-muted">$ npm publish</span>
        {'\n'}
        <span style={{ color: TERM_AMBER }}>✕ termhub-guard: {vis.board.guard_publish}</span>
      </pre>
      <div className={`flex items-center gap-2 rounded-field border bg-canvas p-2.5 text-caption text-frost ${lit(step === 2)}`}>
        <Dot tone="waiting" /> {vis.board.alert}
      </div>
    </Pane>
  );
}

function Ti({ step }: VisualProps) {
  const { vis } = useVis();
  const n = vis.network;
  const Node = ({ label, sub, on }: { label: string; sub?: string; on: boolean }) => (
    <div className={`rounded-field border bg-canvas px-3 py-2.5 text-center ${lit(on)}`}>
      <p className="text-body-sm text-white">{label}</p>
      {sub && <p className="text-caption text-muted">{sub}</p>}
    </div>
  );
  const Arrow = ({ label }: { label: string }) => (
    <p className="text-center font-mono text-caption text-accent">
      ↑ {label}
    </p>
  );
  return (
    <Pane className="justify-center">
      <Node label={n.server} sub="TLS" on={step === 1 || step === 3} />
      <Arrow label={n.out} />
      <div className="grid grid-cols-2 gap-2">
        <Node label={n.client} on={step === 2} />
        <Node label={n.machine} sub={n.closed} on={step === 0} />
      </div>
    </Pane>
  );
}

const VISUALS: Partial<Record<ChapterId, (p: VisualProps) => ReactNode>> = {
  terminais: Terminais,
  agentes: Agentes,
  chat: Chat,
  bolso: Bolso,
  board: Board,
  memoria: Memoria,
  fluxo: Fluxo,
  aprovacao: Aprovacao,
  autonomia: Autonomia,
  ti: Ti,
};

export function hasVisual(id: ChapterId): boolean {
  return id in VISUALS;
}

/** The framed picture of a chapter; nothing for the chapters told in text only. */
export function ChapterVisual({ id, step, agent }: { id: ChapterId } & VisualProps) {
  const Visual = VISUALS[id];
  if (!Visual) return null;
  return (
    <div className="relative h-[340px] w-full overflow-hidden rounded-card border border-border-2 bg-surface md:h-[400px]">
      <Visual step={step} agent={agent} />
    </div>
  );
}
