// Copied from apps/web/src/components/chat/tab-question-text.ts — keep the two in step (same pt-BR copy,
// which is also the translation key).
import { t, tk } from '@/i18n';
import type { TabQuestion, TabQuestionItem, TabQuestionSuggestionItem } from './types';
import { formatDate } from '@/i18n/format';

type TabQuestionChoice = Extract<TabQuestion, { kind: 'choice' }>;
type TabQuestionPermission = Extract<TabQuestion, { kind: 'permission' }>;

/** The value a `ChoiceAnswer` carries, shaped like the mobile-api contract's `answer`/`auto_answer.answer`. */
type ChoiceAnswerLike = { answers: { selected: number[]; text?: string }[] };

/** Why an answer did not reach the tab, by the code the server stored. A row only ever becomes
 * `failed` from a send error — never from `TAB_PROMPT_CHANGED`, which the 409 on the answer call
 * itself already says (`CHAT_MSG.tabPromptChanged`), so that code has no entry here. */
const FAILURE_TEXT: Record<string, string> = {
  MACHINE_OFFLINE: tk('a máquina está offline'),
  AGENT_OUTDATED: tk('o agente da máquina está desatualizado'),
};

/** "0:42", never negative (a countdown at or past `due_at` reads as 0, not a negative number). */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** Whole seconds left until `due_at` (spec 2026-09-26 concierge memory §6/§8), never negative. */
export function autoAnswerSeconds(dueAt: string, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(dueAt) - now) / 1000));
}

/** Whole seconds left of a paused countdown (TER-642), from its `remaining_ms`; never negative. */
export function pausedSeconds(remainingMs: number | undefined): number {
  return Math.max(0, Math.ceil((remainingMs ?? 0) / 1000));
}

/** The countdown's own line (TER-642), by what the server says of it: paused (termhub is in focus
 * nowhere, so the time left stands still), being sent at once (`band: 'high'`, no timer), or counting.
 * `description` is the chosen options' own (`choiceAnswerDescription`), shown when there is one. */
export function autoAnswerLine(mode: 'paused' | 'immediate' | 'counting', values: { time: string; answer: string; description: string | null; reason: string }): string {
  if (mode === 'paused') {
    return values.description
      ? t('Resposta automática pausada, faltam {{time}} — «{{answer}}» ({{description}}). Motivo: {{reason}}', values)
      : t('Resposta automática pausada, faltam {{time}} — «{{answer}}». Motivo: {{reason}}', values);
  }
  if (mode === 'immediate') {
    const { answer, description, reason } = values;
    return description ? t('Respondendo sozinho — «{{answer}}» ({{description}}). Motivo: {{reason}}', { answer, description, reason }) : t('Respondendo sozinho — «{{answer}}». Motivo: {{reason}}', { answer, reason });
  }
  return values.description
    ? t('Resposta automática em {{time}} — «{{answer}}» ({{description}}). Motivo: {{reason}}', values)
    : t('Resposta automática em {{time}} — «{{answer}}». Motivo: {{reason}}', values);
}

/** What a `ChoiceAnswer` would say, one value per question, no question text (the countdown/auto-answer
 * lines only ever show what would be sent, never restate what was asked). */
export function choiceAnswerLabel(payload: { questions: TabQuestionItem[] }, answer: ChoiceAnswerLike): string {
  return payload.questions
    .map((item, i) => {
      const a = answer.answers[i];
      if (!a) return null;
      return a.text ?? a.selected.map((s) => item.options[s]?.label ?? '?').join(', ');
    })
    .filter((v): v is string => v !== null)
    .join(' / ');
}

/** How much of one option's description the countdown line shows. */
const DESCRIPTION_MAX = 80;

/** The chosen options' descriptions, for the countdown line (spec 2026-09-26 concierge memory §8):
 * Claude Code's options often carry their meaning there ("Opção 1" — "faz merge e push para main"), so
 * the label alone does not say what will be sent. Each cut at 80 characters with "…", joined like the
 * labels; null when no chosen option has one (or the answer is free text). */
export function choiceAnswerDescription(payload: { questions: TabQuestionItem[] }, answer: ChoiceAnswerLike): string | null {
  const parts = payload.questions.flatMap((item, i) => {
    const a = answer.answers[i];
    if (!a || a.text !== undefined) return [];
    return a.selected.flatMap((s) => {
      const d = item.options[s]?.description?.trim();
      return d ? [d.length > DESCRIPTION_MAX ? `${d.slice(0, DESCRIPTION_MAX)}…` : d] : [];
    });
  });
  return parts.length > 0 ? parts.join(' / ') : null;
}

/** A countdown's reason as the card shows it: the option the agent recommended (`by: 'automation'`,
 * agentic board D18) reads in the reader's language; any other reason is shown as it was given. */
export function autoAnswerReason(auto: { by?: string; reason: string | null }): string {
  if (auto.by === 'automation') return t('Opção recomendada pelo agente');
  // a permission the automatic run allowed by the project's rules (TER-974): a badge only, no countdown
  if (auto.by === 'automation_permission') return t('Liberada pelas regras do trabalho automático');
  // a manual tab's Claude Code auto mode dialog the server allowed under the hard lock (TER-1210)
  if (auto.by === 'auto_mode_permission') return t('Aprovada no auto mode: passou pela trava dura e pelos seus bloqueios');
  return auto.reason ?? '';
}

/** "Não consegui responder sozinho…" (spec 2026-09-26 concierge memory §6/§8, controller ruling): the
 * countdown's own failure line, shown only while the card is still open. */
export function autoAnswerFailureText(code?: string | null): string {
  switch (code) {
    case 'TAB_PROMPT_CHANGED':
      return t('Não consegui responder sozinho: a pergunta mudou na aba.');
    case 'AUTODECIDE_OFF':
      return t('Resposta automática cancelada: você desligou «Responder sozinho».');
    case 'PRECEDENT_FORGOTTEN':
      return t('Resposta automática cancelada: o precedente foi esquecido.');
    case 'AUTOMATION_OFF':
      return t('Resposta automática cancelada: o trabalho automático foi pausado ou desligado.');
    default:
      return t('Não consegui responder sozinho.');
  }
}

export const tabLabel = (q: TabQuestion): string => (q.tab_name ? t('A aba «{{tab}}»', { tab: q.tab_name }) : t('Uma aba'));

/** The title of a choice card: says so when the question came from Codex (`payload.agent`). */
export const choiceTitle = (q: TabQuestionChoice): string =>
  q.payload.agent === 'codex' ? t('{{tab}} perguntou (o Codex)', { tab: tabLabel(q) }) : t('{{tab}} perguntou', { tab: tabLabel(q) });

/** A permission card's title, also its line in the pending bar (TER-477), so it names the tab: two Codex tabs
 *  must read apart there. Codex's approval is asked in its own words (`payload.question`, shown apart). */
export const permissionTitle = (q: TabQuestionPermission): string =>
  q.payload.agent === 'codex'
    ? t('{{tab}} pede permissão (o Codex)', { tab: tabLabel(q) })
    : t('{{tab}} pede permissão para usar «{{tool}}»', { tab: tabLabel(q), tool: q.payload.tool_name });

/** `error_code` of a card the person dismissed (TER-1140): the wire says `expired` with it, so older apps keep parsing. */
export const DISMISSED_CODE = 'DISMISSED';
const dismissed = (q: TabQuestion): boolean => q.status === 'expired' && q.error_code === DISMISSED_CODE;

export function statusLabel(q: TabQuestion): string {
  switch (q.status) {
    case 'open':
      return '';
    case 'answered':
      return t('Respondida');
    case 'answered_in_tab':
      return t('Respondida na aba');
    case 'expired':
      // closed by the tab itself: removed, its session gone or its agent exited (TER-1140)
      return dismissed(q) ? t('Dispensada') : t('Encerrada — a aba foi fechada');
    case 'failed':
      return t('Falhou — {{reason}}', { reason: t(FAILURE_TEXT[q.error_code ?? ''] ?? tk('não foi possível digitar na aba')) });
  }
}

/** How much of a choice card's first question the compact line shows. */
const COMPACT_QUESTION_MAX = 60;

/** How a settled card ended, in a word, for its compact line (TER-1108): "respondida na aba" when the
 *  tab moved on by itself, "permitida"/"negada" when the chat answered a permission, and so on. */
export function compactQuestionOutcome(q: TabQuestion): string {
  switch (q.status) {
    case 'open':
      return '';
    case 'answered_in_tab':
      return t('respondida na aba');
    case 'answered':
      if (q.kind === 'permission' && q.answer) return q.answer.allow ? t('permitida') : t('negada');
      return t('respondida');
    case 'expired':
      return dismissed(q) ? t('dispensada') : t('encerrada, a aba foi fechada');
    case 'failed':
      return t('falhou');
  }
}

/** What a settled card is about, in a few words: the tool a permission was for, or a choice card's first
 *  question (cut at 60 characters, "+N" when it asked more than one). */
export function compactQuestionSubject(q: TabQuestion): string {
  if (q.kind === 'permission') return q.payload.tool_name;
  const first = q.payload.questions[0]?.question.trim() ?? '';
  const cut = first.length > COMPACT_QUESTION_MAX ? `${first.slice(0, COMPACT_QUESTION_MAX)}…` : first;
  const rest = q.payload.questions.length - 1;
  return rest > 0 ? `${cut} ${t('+{{count}} outras', { count: rest })}` : cut;
}

/** The one line a settled card reads as (TER-1108): "«codex · ChatGPT» · Bash · respondida na aba". Plain
 *  text, never HTML: the tab's name and the question are what an agent wrote. */
export function compactQuestionLine(q: TabQuestion): string {
  const tab = q.tab_name ? `«${q.tab_name}»` : t('Uma aba');
  return `${tab} · ${compactQuestionSubject(q)} · ${compactQuestionOutcome(q)}`;
}

/** The read-only summary a closed card keeps: each question and what was answered, when the chat answered it. */
export function answerSummary(q: TabQuestion): string[] {
  if (q.kind === 'permission') {
    if (!q.answer) return [];
    const option = q.answer.option;
    if (option) return [q.answer.allow ? t('Permitido: «{{option}}»', { option: option.summary ?? option.label }) : t('Negado: «{{option}}»', { option: option.summary ?? option.label })];
    return [q.answer.allow ? t('Permitido') : q.answer.text ? t('Negado: «{{text}}»', { text: q.answer.text }) : t('Negado')];
  }
  const answers = q.answer?.answers;
  return q.payload.questions.map((item, i) => {
    const a = answers?.[i];
    if (!a) return item.question;
    return `${item.question} → ${a.text ?? a.selected.map((s) => item.options[s]?.label ?? '?').join(', ')}`;
  });
}

/** The value a suggestion pre-selects, in `item`'s own option labels (or the free text). */
function suggestionValue(item: TabQuestionItem, hint: TabQuestionSuggestionItem): string {
  return hint.text ?? hint.selected.map((i) => item.options[i]?.label ?? '?').join(', ');
}

/** A memory suggestion backed by a concierge note instead of a past answer (TER-642): no decision id
 * and not the concierge's own suggestion. It has no decision to forget, and the person answered nothing. */
export const isNoteSuggestion = (hint: TabQuestionSuggestionItem): boolean => !hint.decision_id && hint.by !== 'concierge';

/** "você respondeu «X» a «pergunta» em termhub, 24/09/2026": the past-decision sentence, reused as the
 * countdown's "Fonte:" (spec 2026-09-26 concierge memory §8, controller ruling for `by: 'memory'`).
 * A note-backed one says so instead: the person never answered that. */
export function suggestionSourceSentence(item: TabQuestionItem, hint: TabQuestionSuggestionItem): string {
  const date = formatDate(hint.source.answered_at);
  const project = hint.source.project_name ?? t('sem projeto');
  if (isNoteSuggestion(hint)) return t('uma anotação diz «{{answer}}» para «{{question}}» em {{project}}, {{date}}', { answer: suggestionValue(item, hint), question: hint.source.question, project, date });
  return t('você respondeu «{{answer}}» a «{{question}}» em {{project}}, {{date}}', { answer: suggestionValue(item, hint), question: hint.source.question, project, date });
}

/** "Sugestão da memória" (or "Sugestão do concierge") under a pre-selected question (chat decision
 * memory spec 2026-09-26 §5.1, concierge memory §5.4), copied from
 * `apps/web/src/components/chat/tab-question-text.ts` (`suggestionLine`) — same pt-BR copy. `item`'s
 * `selected` is already in this question's own option indexes. */
export function suggestionLine(item: TabQuestionItem, hint: TabQuestionSuggestionItem): string {
  if (hint.by === 'concierge') return t('Sugestão do concierge: «{{answer}}». Motivo: {{reason}}', { answer: suggestionValue(item, hint), reason: hint.reason ?? '' });
  return t('Sugestão da memória: {{source}}', { source: suggestionSourceSentence(item, hint) });
}

/** Whether a choice card offers "Vale para todos os projetos" (TER-1319): some pre-selected question came
 *  from another project's precedent (`other_project`), and every such question still holds exactly what
 *  the suggestion pre-selected — the person edited none of them. `selected`/`texts` are the card's own
 *  state, one entry per question. */
export function offersEverywhere(hint: TabQuestionSuggestionItem[], selected: number[][], texts: string[]): boolean {
  const others = hint.filter((h) => h.other_project);
  if (others.length === 0) return false;
  return others.every((h) => {
    const text = texts[h.question_index]?.trim() ?? '';
    if (h.text !== undefined) return text === h.text.trim();
    if (text !== '') return false;
    const mine = [...(selected[h.question_index] ?? [])].sort((a, b) => a - b);
    const theirs = [...h.selected].sort((a, b) => a - b);
    return mine.length === theirs.length && mine.every((v, i) => v === theirs[i]);
  });
}
