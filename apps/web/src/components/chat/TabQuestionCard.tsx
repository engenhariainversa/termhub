import { useTranslation } from '../../i18n';
import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { PermissionOption, TabQuestion, TabQuestionAnswer, TabQuestionChoice, TabQuestionPermission, TabQuestionScreen, TabQuestionSuggestionItem } from '../../lib/types';
import { AutoDecisionBadge } from './AutoDecisionBadge';
import { ChatReplyButton } from './ChatReplyButton';
import { answerSummary, autoAnswerFailureText, autoAnswerReason, autoAnswerSeconds, choiceAnswerDescription, choiceAnswerLabel, choiceTitle, compactQuestionLine, formatCountdown, pausedAutoAnswerSeconds, permissionTitle, statusLabel, suggestionLine, suggestionSourceSentence, tabLabel } from './tab-question-text';

/**
 * Which settled cards the person opened, by id, outside the component (TER-1108): the thread remounts a
 * card when its row folds into an accordion or the panel reloads, and one the person opened must not
 * snap shut.
 */
const expandedIds = new Set<string>();

/** The glyph a settled card's compact line starts with: how it ended, at a glance. */
function compactGlyph(question: TabQuestion): { glyph: string; tone: string } {
  if (question.status === 'failed') return { glyph: '✗', tone: 'text-danger' };
  if (question.status === 'expired') return { glyph: '○', tone: 'text-fg-dim' };
  if (question.status === 'answered' && question.kind === 'permission' && question.answer && !question.answer.allow) return { glyph: '✗', tone: 'text-danger' };
  return { glyph: '✓', tone: 'text-ok' };
}

export interface TabQuestionCardProps {
  question: TabQuestion;
  /** This card's answer is in flight: every control is disabled. */
  answering: boolean;
  /** Why the last answer did not go through (the server's text, or the panel's own translated one). */
  error?: string | null;
  /** Takes the question's id, so the panel can pass one stable callback to every card. */
  onAnswer: (id: string, body: TabQuestionAnswer) => void;
  /** The tab's live excerpt and its dialog's options, for a permission card while it is open. Stable across renders. */
  loadScreen?: (id: string) => Promise<TabQuestionScreen>;
  /** "Esquecer esta decisão" on a suggestion line (chat decision memory spec §5.1): forgets the past
   *  decision it came from, then the card clears that question's pre-selection. */
  onForget?: (decisionId: string) => Promise<void>;
  /** "Cancelar" on a countdown (spec 2026-09-26 concierge memory §6): like `onAnswer`, fire-and-forget —
   *  `ChatPanel` calls the API, updates this question from the response and surfaces a failure through
   *  `error` (409 `NOT_SCHEDULED` — the countdown already sent — gets its own sentence). */
  onCancelAutoAnswer?: (id: string) => void;
  /** "Responder no chat" (TER-849): quotes this card in the composer, where "Responder" answers the tab. */
  onReply?: (question: TabQuestion) => void;
  /** "Dispensar" (TER-1140): takes the card out of the pending list after a light confirmation; the tab is not
   *  touched. Fire-and-forget like `onAnswer`. */
  onDismiss?: (id: string) => void;
  /** "Vale para todos os projetos" (TER-1319): answers exactly like "Responder", then makes the other
   *  project's precedent that pre-selected the card hold in every project. Fire-and-forget like `onAnswer`;
   *  absent = no such button. */
  onAnswerEverywhere?: (id: string, body: TabQuestionAnswer) => void;
  /** How that last "Vale para todos os projetos" went: shown on the card, folded or not. */
  notice?: { text: string; tone: 'ok' | 'danger' } | null;
}

/** The pre-selection of question `i` still says what `h` suggested: nothing toggled or typed over it. */
function stillSuggested(h: TabQuestionSuggestionItem, selected: number[], text: string): boolean {
  const want = (h.text ?? '').trim();
  if (want) return text.trim() === want;
  if (text.trim()) return false;
  const a = [...selected].sort((x, y) => x - y);
  const b = [...h.selected].sort((x, y) => x - y);
  return a.length === b.length && a.every((v, k) => v === b[k]);
}

/**
 * A question an agent in a tab asked, inline in the thread (spec 2026-09-25 §6.2). Presentational:
 * the request and the error handling live in `ChatPanel`. Everything shown is plain text — never HTML.
 */
export const TabQuestionCard = memo(function TabQuestionCard(props: TabQuestionCardProps) {
  const { t } = useTranslation();
  const { question, error } = props;
  // TER-1108: a card nobody has to answer any more — answered here, in the tab, by a rule or by the
  // countdown, expired or failed — reads as one neutral line, and opens to the whole card on a click. Only
  // a card still waiting on the person keeps its full form and its attention border; the moment it is
  // answered it folds by itself.
  const settled = question.status !== 'open';
  const [expanded, setExpanded] = useState(() => expandedIds.has(question.id));
  const toggle = (open: boolean) => {
    if (open) expandedIds.add(question.id);
    else expandedIds.delete(question.id);
    setExpanded(open);
  };
  if (settled && !expanded) {
    const { glyph, tone } = compactGlyph(question);
    return (
      // `data-chat-card`: how the pending bar and a reply's quote find this card (TER-477, TER-849). No
      // `chat-enter`: the line replaces a card that was already on screen, and fading it in would blink.
      <li data-chat-card={question.id} data-compact="" className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-xs text-fg-dim">
        <span aria-hidden="true" className={tone}>
          {glyph}
        </span>
        {/* Plain text only (a tab's name, a question an agent wrote): the whole card is behind "Ver detalhes". */}
        <span className="min-w-0 flex-1 truncate text-fg-muted" title={compactQuestionLine(question)}>
          {compactQuestionLine(question)}
        </span>
        {question.auto_decision && <AutoDecisionBadge decision={question.auto_decision} />}
        {props.notice && <span className={`shrink-0 ${props.notice.tone === 'ok' ? 'text-ok' : 'text-danger'}`}>{props.notice.text}</span>}
        <button type="button" className="shrink-0 underline hover:text-fg" aria-expanded={false} onClick={() => toggle(true)}>
          {t('Ver detalhes')}
        </button>
      </li>
    );
  }
  return (
    // `data-chat-card`: how the pending bar finds this card to scroll to it (TER-477). A settled card waits
    // on nobody, so it drops the attention border.
    <li data-chat-card={question.id} className={`chat-enter group rounded-xl border ${settled ? 'border-line' : 'border-attention/40'} bg-bg-2 px-4 py-3 text-sm`}>
      {settled && (
        <div className="flex justify-end">
          <button type="button" className="text-xs text-fg-dim underline hover:text-fg" aria-expanded onClick={() => toggle(false)}>
            {t('Recolher')}
          </button>
        </div>
      )}
      {question.kind === 'choice' ? <ChoiceBody {...props} question={question} /> : <PermissionBody {...props} question={question} />}
      {(props.onReply || (!settled && props.onDismiss)) && (
        <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
          {!settled && props.onDismiss && <DismissControl id={question.id} disabled={props.answering} onDismiss={props.onDismiss} />}
          {props.onReply && <ChatReplyButton label={t('Responder no chat')} onClick={() => props.onReply?.(question)} />}
        </div>
      )}
      {/* TER-641: the countdown decides (or decided) this card by itself, from memory. */}
      {question.auto_decision && <AutoDecisionBadge decision={question.auto_decision} />}
      {question.status !== 'open' && <p className="mt-1 text-xs text-fg-dim">{statusLabel(question)}</p>}
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      {props.notice && <p className={`mt-1 text-xs ${props.notice.tone === 'ok' ? 'text-ok' : 'text-danger'}`}>{props.notice.text}</p>}
    </li>
  );
});

/** "Dispensar", then "Dispensar este card?" with yes/no in its place: a light confirmation, no dialog (TER-1140). */
function DismissControl({ id, disabled, onDismiss }: { id: string; disabled: boolean; onDismiss: (id: string) => void }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button type="button" className="text-xs text-fg-dim underline hover:text-fg" disabled={disabled} title={t('Tira este card da lista de pendências. A aba não é tocada.')} onClick={() => setConfirming(true)}>
        {t('Dispensar')}
      </button>
    );
  }
  return (
    <span className="flex items-center gap-2 text-xs text-fg-muted">
      {t('Dispensar este card?')}
      <button type="button" className="btn-ghost text-xs" disabled={disabled} onClick={() => onDismiss(id)}>
        {t('Sim, dispensar')}
      </button>
      <button type="button" className="text-xs text-fg-dim underline hover:text-fg" onClick={() => setConfirming(false)}>
        {t('Não')}
      </button>
    </span>
  );
}

function ChoiceBody({ question, answering, onAnswer, onForget, onCancelAutoAnswer, onAnswerEverywhere }: TabQuestionCardProps & { question: TabQuestionChoice }) {
  const { t } = useTranslation();
  const items = question.payload.questions;
  const [current, setCurrent] = useState(0);
  // Pre-selected from a similar past decision (spec 2026-09-26 §4.2/§5.1): only present while the card
  // is `open`, and only for the questions that matched. `hint` shrinks as each is forgotten.
  const [hint, setHint] = useState(() => question.suggestion?.items ?? []);
  const [selected, setSelected] = useState<number[][]>(() => items.map((_, i) => hint.find((s) => s.question_index === i)?.selected ?? []));
  const [texts, setTexts] = useState<string[]>(() => items.map((_, i) => hint.find((s) => s.question_index === i)?.text ?? ''));
  // Which questions the person has looked at (the first one is shown at once). A pre-selected answer on
  // a tab never opened must not go out with "Responder", so it waits until every suggested one was seen.
  const [viewed, setViewed] = useState<boolean[]>(() => items.map((_, i) => i === 0));
  // A suggestion can land after the card is on screen (the concierge's wake → `answer_tab_question`
  // path, 10–60 s later): `hint` follows it, keyed by its items' contents so a republish of the same
  // suggestion changes nothing (and never brings back one the person forgot). It also becomes the
  // pre-selection — but only while the person has not edited the card: their own choice always wins.
  const touched = useRef(false);
  const suggestionStamp = JSON.stringify(question.suggestion?.items ?? []);
  const seededStamp = useRef(suggestionStamp);
  useEffect(() => {
    if (seededStamp.current === suggestionStamp) return;
    seededStamp.current = suggestionStamp;
    const next = question.suggestion?.items ?? [];
    setHint(next);
    if (touched.current) return;
    setSelected(items.map((_, i) => next.find((s) => s.question_index === i)?.selected ?? []));
    setTexts(items.map((_, i) => next.find((s) => s.question_index === i)?.text ?? ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionStamp]);
  /** Automatic answer countdown (spec 2026-09-26 concierge memory §6/§8): unlike the pre-selection
   *  above, this one tracks `question.auto_answer` on every render — `ChatPanel` owns the cancel call and hands
   *  this card the updated question back, so the countdown/cancelled/sent/failed state always follows
   *  the current prop (a websocket event updates it exactly the same way). */
  const auto = question.auto_answer ?? null;
  // TER-642: out of focus the server pauses the countdown — `due_at` then means nothing and what is
  // left is `remaining_ms`, frozen until the card is republished with a fresh `due_at`.
  const paused = auto?.status === 'scheduled' && auto.paused === true && typeof auto.remaining_ms === 'number';
  const [seconds, setSeconds] = useState(() => (auto?.status === 'scheduled' && !paused ? autoAnswerSeconds(auto.due_at) : 0));
  const [forgettingPrecedent, setForgettingPrecedent] = useState(false);
  useEffect(() => {
    if (auto?.status !== 'scheduled' || paused) return;
    const dueAt = auto.due_at;
    const tick = () => setSeconds(autoAnswerSeconds(dueAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [auto?.status, paused, auto?.status === 'scheduled' ? auto.due_at : null]);
  // "Cancelar" resolved (or a websocket event landed): the proposed answer becomes this question's own
  // pre-selection, now editable — regardless of whether a matching `suggestion` item also exists.
  useEffect(() => {
    if (auto?.status !== 'cancelled') return;
    const a = auto.answer;
    setSelected(items.map((_, i) => a.answers[i]?.selected ?? []));
    setTexts(items.map((_, i) => a.answers[i]?.text ?? ''));
    setViewed(items.map(() => true));
    // Only the transition into `cancelled` re-seeds the pre-selection — once there, the person's own
    // edits (toggling an option, forgetting a suggestion) must not be overwritten by this effect again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto?.status]);
  const title = <p className="font-medium text-fg">{choiceTitle(question)}</p>;
  if (question.status !== 'open') {
    // The countdown is over, but a `failed` one is never shown on a closed card (controller ruling): it
    // only ever explains why *this still-open card* has not answered itself; a `sent` one is the
    // successful automatic answer below (`answered_via: 'auto'`).
    const autoAnswered = question.answered_via === 'auto' && question.auto_answer;
    const forgetPrecedent = async () => {
      if (!question.auto_answer) return;
      setForgettingPrecedent(true);
      try {
        await Promise.allSettled(question.auto_answer.sources.filter((s) => s.kind === 'decision').map((s) => onForget?.(s.id)));
      } finally {
        setForgettingPrecedent(false);
      }
    };
    return (
      <>
        {title}
        <ul className="mt-1 space-y-0.5 whitespace-pre-wrap text-fg">
          {answerSummary(question).map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
        {autoAnswered && (
          <>
            <p className="mt-1 text-fg-dim">{t('Respondida automaticamente: «{{answer}}» — motivo {{reason}}', { answer: choiceAnswerLabel(question.payload, question.auto_answer!.answer), reason: autoAnswerReason(question.auto_answer!) })}</p>
            <button type="button" className="btn-ghost mt-1 text-xs" disabled={forgettingPrecedent} onClick={() => void forgetPrecedent()}>
              {t('Esquecer o precedente')}
            </button>
          </>
        )}
      </>
    );
  }
  // A countdown `scheduled`, or `sent` on a card still open (the send is in flight): no interactive
  // options. While the server still says `scheduled` — even past 0:00 on this device's clock, which
  // may run ahead of the sweeper's — the line, "Cancelar" and "Responder agora" stay (the cancel can
  // still win), with "Enviando…" beside them once the clock ran out; only `sent` leaves "Enviando…"
  // alone (spec 2026-09-26 concierge memory §6/§8).
  const sending = auto?.status === 'sent';
  const counting = auto?.status === 'scheduled';
  if (counting || sending) {
    const description = choiceAnswerDescription(question.payload, auto!.answer);
    // TER-642: a score at or above the person's high threshold is sent at once (due in a few seconds),
    // so it reads as an answer going out, not as a countdown to wait for.
    const immediate = !paused && auto!.band === 'high';
    const answerValues = { answer: choiceAnswerLabel(question.payload, auto!.answer), reason: autoAnswerReason(auto!) };
    const lineValues = { ...answerValues, time: formatCountdown(paused ? pausedAutoAnswerSeconds(auto!.remaining_ms!) : seconds) };
    let line: string;
    if (immediate) {
      line = description ? t('Respondendo sozinho — «{{answer}}» ({{description}}). Motivo: {{reason}}', { ...answerValues, description }) : t('Respondendo sozinho — «{{answer}}». Motivo: {{reason}}', answerValues);
    } else if (paused) {
      line = description
        ? t('Resposta automática pausada, faltam {{time}} — «{{answer}}» ({{description}}). Motivo: {{reason}}', { ...lineValues, description })
        : t('Resposta automática pausada, faltam {{time}} — «{{answer}}». Motivo: {{reason}}', lineValues);
    } else {
      line = description
        ? t('Resposta automática em {{time}} — «{{answer}}» ({{description}}). Motivo: {{reason}}', { ...lineValues, description })
        : t('Resposta automática em {{time}} — «{{answer}}». Motivo: {{reason}}', lineValues);
    }
    if (auto!.by === 'memory') {
      const decisionIds = new Set(auto!.sources.filter((s) => s.kind === 'decision').map((s) => s.id));
      const idx = items.findIndex((_, i) => hint.some((h) => h.question_index === i && decisionIds.has(h.decision_id)));
      const backing = idx === -1 ? undefined : hint.find((h) => h.question_index === idx);
      if (backing) line = t('{{line}} Fonte: {{source}}', { line, source: suggestionSourceSentence(items[idx]!, backing) });
    }
    return (
      <>
        {title}
        {sending ? (
          <p className="mt-1 text-fg-dim">{t('Enviando…')}</p>
        ) : (
          <>
            <p className="mt-1 whitespace-pre-wrap text-fg">{line}</p>
            {paused && <p className="mt-1 text-xs text-fg-dim">{t('A contagem só corre com o termhub em foco.')}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" className="btn-ghost" disabled={answering} onClick={() => onCancelAutoAnswer?.(question.id)}>
                {t('Cancelar')}
              </button>
              {!immediate && (
                <button type="button" className="btn-primary" disabled={answering} onClick={() => onAnswer(question.id, auto!.answer)}>
                  {t('Responder agora')}
                </button>
              )}
              {!paused && !immediate && seconds <= 0 && <span className="text-xs text-fg-dim">{t('Enviando…')}</span>}
            </div>
          </>
        )}
      </>
    );
  }
  const answers = items.map((_, i) => (texts[i]!.trim() ? { selected: [], text: texts[i]!.trim() } : { selected: [...selected[i]!].sort((a, b) => a - b) }));
  const complete = answers.every((a) => 'text' in a || a.selected.length > 0);
  const suggestedUnseen = hint.some((h) => !viewed[h.question_index]);
  const show = (i: number) => {
    setCurrent(i);
    setViewed((prev) => prev.map((v, j) => v || j === i));
  };
  const item = items[current]!;
  const typing = texts[current]!.trim() !== '';
  const toggle = (option: number) => {
    touched.current = true;
    setSelected((prev) => prev.map((s, j) => (j !== current ? s : item.multi_select ? (s.includes(option) ? s.filter((x) => x !== option) : [...s, option]) : [option])));
  };
  // WAI-ARIA tabs (spec 2026-09-26 §4.12): each tab names the panel it controls, the panel names its tab,
  // only the selected tab is in the tab order, and the arrows move between questions (wrapping).
  const tabs = items.length > 1;
  const tabId = (i: number) => `${question.id}-tab-${i}`;
  const panelId = `${question.id}-panel`;
  const descriptionId = (option: number) => `${question.id}-${current}-option-${option}-description`;
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (current + step + items.length) % items.length;
    show(next);
    document.getElementById(tabId(next))?.focus();
  };
  const currentHint = hint.find((s) => s.question_index === current);
  const otherProject = hint.filter((h) => h.other_project);
  const everywhere = !!onAnswerEverywhere && otherProject.length > 0 && otherProject.every((h) => stillSuggested(h, selected[h.question_index] ?? [], texts[h.question_index] ?? ''));
  /** "Esquecer esta decisão": the pre-selection it explains is cleared regardless of whether the
   *  DELETE succeeds — the server answers 204 even for a decision already gone. */
  const forget = (h: TabQuestionSuggestionItem) => {
    touched.current = true;
    const clear = () => {
      setHint((prev) => prev.filter((s) => s !== h));
      setSelected((prev) => prev.map((s, j) => (j === h.question_index ? [] : s)));
      setTexts((prev) => prev.map((v, j) => (j === h.question_index ? '' : v)));
    };
    const result = onForget?.(h.decision_id);
    if (result) void result.then(clear, clear);
    else clear();
  };
  return (
    <>
      {title}
      {tabs && (
        <div role="tablist" aria-label={t('Perguntas')} className="mt-2 flex flex-wrap gap-1" onKeyDown={onTabKey}>
          {items.map((it, i) => (
            <button
              key={i}
              id={tabId(i)}
              type="button"
              role="tab"
              aria-selected={i === current}
              aria-controls={panelId}
              tabIndex={i === current ? 0 : -1}
              className={i === current ? 'btn-primary' : 'btn-ghost'}
              onClick={() => show(i)}
            >
              {hint.some((h) => h.question_index === i) ? t('{{label}} · sugerida', { label: it.header || t('Pergunta {{n}}', { n: i + 1 }) }) : it.header || t('Pergunta {{n}}', { n: i + 1 })}
            </button>
          ))}
        </div>
      )}
      <fieldset id={panelId} className="mt-2" disabled={answering} {...(tabs ? { role: 'tabpanel', 'aria-labelledby': tabId(current) } : {})}>
        <legend className="whitespace-pre-wrap text-fg">{item.question}</legend>
        {item.options.map((o, oi) => (
          <label key={oi} className="mt-1 flex items-start gap-2">
            <input
              type={item.multi_select ? 'checkbox' : 'radio'}
              name={`${question.id}-${current}`}
              aria-label={o.recommended ? t('{{label}}, recomendada', { label: o.label }) : o.label}
              aria-describedby={o.description ? descriptionId(oi) : undefined}
              checked={selected[current]!.includes(oi)}
              disabled={typing}
              onChange={() => toggle(oi)}
            />
            <span>
              <span className="text-fg">{o.label}</span>
              {o.recommended && <span className="ml-2 rounded bg-accent/20 px-1 text-xs text-fg">{t('Recomendada')}</span>}
              {o.description && (
                <span id={descriptionId(oi)} className="block text-xs text-fg-dim">
                  {o.description}
                </span>
              )}
            </span>
          </label>
        ))}
        <label className="mt-2 block text-xs text-fg-dim">
          {t('Outra resposta')}
          <input
            type="text"
            className="input mt-1"
            maxLength={2000}
            value={texts[current]}
            onChange={(e) => {
              touched.current = true;
              setTexts((prev) => prev.map((v, j) => (j === current ? e.target.value : v)));
            }}
          />
        </label>
      </fieldset>
      {currentHint && (
        <div className="mt-2">
          <p className="text-xs text-fg-dim">{suggestionLine(item, currentHint)}</p>
          {/* No decision behind it (`decision_id: ""`: a concierge suggestion that cited none, or one
              backed by a note, TER-642): nothing to forget. */}
          {currentHint.decision_id !== '' && (
            <button type="button" className="btn-ghost mt-1 text-xs" disabled={answering} onClick={() => forget(currentHint)}>
              {t('Esquecer esta decisão')}
            </button>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary" disabled={answering || !complete || suggestedUnseen} onClick={() => onAnswer(question.id, { answers })}>
          {t('Responder')}
        </button>
        {/* TER-1319: the pre-selection came from another project (TER-1318) and the person kept it — they
            can make it hold everywhere. Gone the moment they change any such answer. */}
        {everywhere && (
          <button type="button" className="btn-ghost" disabled={answering || !complete || suggestedUnseen} onClick={() => onAnswerEverywhere?.(question.id, { answers })}>
            {t('Vale para todos os projetos')}
          </button>
        )}
      </div>
      {everywhere && <p className="mt-1 text-xs text-fg-dim">{t('Os próximos projetos usam esta resposta sem perguntar.')}</p>}
      {auto?.status === 'failed' && <p className="mt-2 text-xs text-danger">{autoAnswerFailureText(auto.error_code)}</p>}
    </>
  );
}

function PermissionBody({ question, answering, onAnswer, loadScreen }: TabQuestionCardProps & { question: TabQuestionPermission }) {
  const { t } = useTranslation();
  const open = question.status === 'open';
  const codex = question.payload.agent === 'codex';
  const [screen, setScreen] = useState<string | null>(null);
  // The dialog's own options (TER-995): one button each, so "don't ask again" or "auto mode" can be
  // chosen from here. Empty until the screen is read, or when it shows no menu this card can trust.
  const [options, setOptions] = useState<PermissionOption[]>([]);
  const [denying, setDenying] = useState(false);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!open || !loadScreen) return;
    let alive = true;
    // A card whose tab moved on answers 409 here: it simply shows no excerpt.
    loadScreen(question.id).then(
      (read) => {
        if (!alive) return;
        setScreen(read.text);
        setOptions(read.options ?? []);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [open, question.id, loadScreen]);
  return (
    <>
      <p className="whitespace-pre-wrap text-fg">{permissionTitle(question)}</p>
      {!codex && question.payload.hint && <p className="mt-1 whitespace-pre-wrap break-all font-mono text-xs text-fg">{question.payload.hint}</p>}
      {codex && (
        <>
          {question.payload.question && <p className="mt-1 whitespace-pre-wrap text-fg">{question.payload.question}</p>}
          <p className="mt-1 whitespace-pre-wrap text-xs text-fg-dim">{`${tabLabel(question)} · «${question.payload.tool_name}»`}</p>
        </>
      )}
      {open && screen !== null && (
        <details className="mt-2" open>
          <summary className="cursor-pointer text-xs text-fg-dim">{t('Tela da aba')}</summary>
          <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs text-fg">{screen}</pre>
        </details>
      )}
      {open ? (
        <>
          {options.length > 0 && (
            <div role="group" aria-label={t('Opções da aba')} className="mt-2 flex flex-wrap gap-2">
              {options.map((o) => (
                <button
                  key={o.number}
                  type="button"
                  title={o.label}
                  className={o.highlight ? 'btn-primary' : o.allow ? 'btn-ghost' : 'btn-danger'}
                  disabled={answering}
                  onClick={() => onAnswer(question.id, { allow: o.allow, option: { number: o.number, label: o.label } })}
                >
                  {`${o.number}. ${o.summary}`}
                </button>
              ))}
            </div>
          )}
          {/* "Permitir" and "Negar" stay as shortcuts: the dialog's first option, and Escape (its last). */}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={answering} onClick={() => onAnswer(question.id, { allow: true })}>
              {t('Permitir')}
            </button>
            <button type="button" className="btn-danger" disabled={answering} onClick={() => onAnswer(question.id, { allow: false })}>
              {t('Negar')}
            </button>
            <button type="button" className="btn-ghost" disabled={answering} onClick={() => setDenying(true)}>
              {t('Negar e dizer…')}
            </button>
          </div>
          {denying && (
            <div className="mt-2 flex gap-2">
              <input aria-label={t('O que dizer à aba')} className="input" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
              <button type="button" className="btn-danger" disabled={answering || !text.trim()} onClick={() => onAnswer(question.id, { allow: false, text: text.trim() })}>
                {t('Enviar')}
              </button>
            </div>
          )}
        </>
      ) : (
        answerSummary(question).map((line, i) => (
          <p key={i} className="mt-1 text-fg">
            {line}
          </p>
        ))
      )}
    </>
  );
}
