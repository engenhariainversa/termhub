import { memo, useEffect, useRef, useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import type { TTabQuestionAnswerBody, TTabQuestionScreenResponse } from '@/services/api/contract';
import { useTranslation } from '@/i18n';
import { AppText, Button } from '@/ui';
import { AutoDecisionBadge } from './auto-decision-badge';
import { answerSummary, autoAnswerFailureText, autoAnswerLine, autoAnswerReason, autoAnswerSeconds, choiceAnswerDescription, choiceAnswerLabel, choiceTitle, compactQuestionLine, formatCountdown, offersEverywhere, pausedSeconds, permissionTitle, statusLabel, suggestionLine, suggestionSourceSentence } from '../model/tab-question-text';
import type { TabQuestion, TabQuestionAnswerOptions, TabQuestionSuggestionItem } from '../model/types';

/** Which settled cards the person opened, by id, outside the component (TER-1108): the list recycles rows
 * and remounts a card when its row folds into an accordion, and one the person opened must not snap shut. */
const expandedIds = new Set<string>();

/** The glyph a settled card's compact line starts with: how it ended, at a glance. */
function compactGlyph(question: TabQuestion): string {
  if (question.status === 'failed') return '✗';
  if (question.status === 'expired') return '○';
  if (question.status === 'answered' && question.kind === 'permission' && question.answer && !question.answer.allow) return '✗';
  return '✓';
}

type Props = {
  question: TabQuestion;
  /** This card's answer is in flight. */
  busy: boolean;
  /** Why this card's last answer did not go through (pt-BR). */
  error?: string | null;
  /** `opts.everywhere` is "Vale para todos os projetos" (TER-1319): the same answer, then the other
   *  project's precedent holds in every project. */
  onAnswer(questionId: string, body: TTabQuestionAnswerBody, opts?: TabQuestionAnswerOptions): void;
  /** The tab's excerpt and its dialog's options (TER-995); null when it could not be read. */
  loadScreen(questionId: string): Promise<TTabQuestionScreenResponse | null>;
  /** "Esquecer esta decisão" on a suggestion line (chat decision memory spec 2026-09-26 §5.1):
   *  forgets the past decision it came from, then the card clears that question's pre-selection
   *  regardless of whether the call succeeds — the server answers 204 even for a decision already
   *  gone. Omitted on a permission card, which never carries a suggestion. */
  onForget?(decisionId: string): Promise<void>;
  /** "Cancelar" on a countdown (concierge memory spec 2026-09-26 §6): like `onAnswer`, fire-and-forget —
   *  the store calls the API, updates this question from the response and surfaces a failure through
   *  `error` (409 `NOT_SCHEDULED` — the countdown already sent — gets its own sentence). Omitted on a
   *  permission card, which never carries a countdown. */
  onCancelAutoAnswer?(questionId: string): void;
  /** "Dispensar" (TER-1140): takes the card off the pending list after a light confirmation; the tab is not
   *  touched. Fire-and-forget like `onAnswer`. */
  onDismiss?(questionId: string): void;
};
type Choice = Extract<TabQuestion, { kind: 'choice' }>;
type Permission = Extract<TabQuestion, { kind: 'permission' }>;

const INPUT = 'rounded-xl border border-app-border bg-app-surface px-4 py-3 text-base text-app-text placeholder:text-app-muted';

/** A question an agent in a tab asked (spec 2026-09-25 §6.3), the web card's twin: options with the
 * recommended one marked, "Outra resposta", or Permitir / Negar / Negar e dizer… — no PIN. Memoised:
 * `onAnswer` and `loadScreen` are the store's own (stable) actions. */
export const TabQuestionCard = memo(function TabQuestionCard(props: Props) {
  // Re-renders the card (and the model's composed lines) when the language changes.
  const { t } = useTranslation();
  const { question } = props;
  // TER-1108: a card nobody has to answer any more — answered here, in the tab, by a rule or by the
  // countdown, expired or failed — reads as one neutral line, and opens to the whole card on a tap. Only
  // a card still waiting on the person keeps its full form and its accent border; the moment it is
  // answered it folds by itself.
  const settled = question.status !== 'open';
  const [expanded, setExpanded] = useState(() => expandedIds.has(question.id));
  const toggle = (open: boolean) => {
    if (open) expandedIds.add(question.id);
    else expandedIds.delete(question.id);
    setExpanded(open);
  };
  if (settled && !expanded) {
    return (
      <Pressable
        testID={`tab-question-${question.id}`}
        accessibilityRole="button"
        accessibilityLabel={t('Ver detalhes')}
        accessibilityState={{ expanded: false }}
        onPress={() => toggle(true)}
        className="flex-row items-center gap-2 rounded-xl px-2 py-1"
      >
        <AppText variant="muted">{compactGlyph(question)}</AppText>
        {/* Plain text only (a tab's name, a question an agent wrote): the whole card is behind the tap. */}
        <AppText variant="muted" numberOfLines={1} className="flex-1">
          {compactQuestionLine(question)}
        </AppText>
        {question.auto_decision ? <AutoDecisionBadge decision={question.auto_decision} /> : null}
      </Pressable>
    );
  }
  return (
    // The testID disambiguates this card's own controls (e.g. "Enviar" on a permission's deny-text
    // form) from the composer's own button of the same accessible name, both on screen at once. A
    // settled card waits on nobody, so it drops the accent border.
    <View testID={`tab-question-${question.id}`} className={`gap-3 rounded-2xl border ${settled ? 'border-app-border' : 'border-app-accent'} bg-app-surface2 p-4`}>
      {settled ? (
        <View className="flex-row justify-end">
          <Button label={t('Recolher')} variant="ghost" onPress={() => toggle(false)} />
        </View>
      ) : null}
      {question.kind === 'choice' ? <ChoiceBody {...props} question={question} /> : <PermissionBody {...props} question={question} />}
      {/* TER-641: the countdown decides (or decided) this card by itself, from memory. */}
      {question.auto_decision ? <AutoDecisionBadge decision={question.auto_decision} /> : null}
      {question.status !== 'open' ? <AppText variant="muted">{statusLabel(question)}</AppText> : null}
      {!settled && props.onDismiss ? <DismissControl id={question.id} busy={props.busy} onDismiss={props.onDismiss} /> : null}
      {props.error ? <AppText className="text-app-danger">{props.error}</AppText> : null}
    </View>
  );
});

/** "Dispensar", then "Dispensar este card?" with yes/no in its place: a light confirmation, no dialog (TER-1140). */
function DismissControl({ id, busy, onDismiss }: { id: string; busy: boolean; onDismiss(id: string): void }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <View className="flex-row justify-end">
        <Button label={t('Dispensar')} variant="ghost" disabled={busy} onPress={() => setConfirming(true)} />
      </View>
    );
  }
  return (
    <View className="flex-row flex-wrap items-center justify-end gap-2">
      <AppText variant="muted">{t('Dispensar este card?')}</AppText>
      <Button label={t('Sim, dispensar')} variant="secondary" disabled={busy} onPress={() => onDismiss(id)} />
      <Button label={t('Não')} variant="ghost" onPress={() => setConfirming(false)} />
    </View>
  );
}

function ChoiceBody({ question, busy, onAnswer, onForget, onCancelAutoAnswer }: Props & { question: Choice }) {
  const { t } = useTranslation();
  const items = question.payload.questions;
  const [current, setCurrent] = useState(0);
  // Pre-selected from a similar past decision (chat decision memory spec 2026-09-26 §4.2/§5.1): only
  // present while the card is `open`, and only for the questions that matched. `hint` shrinks as
  // each is forgotten.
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
  /** Automatic answer countdown (concierge memory spec 2026-09-26 §6/§8): unlike the pre-selection
   *  above, this one tracks `question.auto_answer` on every render — the store owns the cancel call and
   *  hands this card the updated question back, so the countdown/cancelled/sent/failed state always
   *  follows the current prop (a socket event updates it exactly the same way). */
  const auto = question.auto_answer ?? null;
  // TER-642: the countdown only runs while termhub is in focus somewhere. Paused, `due_at` means nothing:
  // the time left is `remaining_ms`, standing still until the server republishes the card with a new `due_at`.
  const paused = auto?.status === 'scheduled' && auto.paused === true;
  const pausedLeft = paused ? pausedSeconds(auto.remaining_ms) : 0;
  const [seconds, setSeconds] = useState(() => (auto?.status !== 'scheduled' ? 0 : paused ? pausedLeft : autoAnswerSeconds(auto.due_at)));
  const [forgettingPrecedent, setForgettingPrecedent] = useState(false);
  useEffect(() => {
    if (auto?.status !== 'scheduled') return;
    if (paused) return setSeconds(pausedLeft);
    const dueAt = auto.due_at;
    const tick = () => setSeconds(autoAnswerSeconds(dueAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [auto?.status, auto?.status === 'scheduled' ? auto.due_at : null, paused, pausedLeft]);
  // "Cancelar" resolved (or a socket event landed): the proposed answer becomes this question's own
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
  const title = <AppText variant="label">{choiceTitle(question)}</AppText>;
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
      <View className="gap-1">
        {title}
        {answerSummary(question).map((line, i) => (
          <AppText key={i}>{line}</AppText>
        ))}
        {autoAnswered ? (
          <View className="gap-1">
            <AppText variant="muted">{t('Respondida automaticamente: «{{answer}}» — motivo {{reason}}', { answer: choiceAnswerLabel(question.payload, question.auto_answer!.answer), reason: autoAnswerReason(question.auto_answer!) })}</AppText>
            <Button label={t('Esquecer o precedente')} variant="ghost" disabled={forgettingPrecedent} onPress={() => void forgetPrecedent()} />
          </View>
        ) : null}
      </View>
    );
  }
  // A countdown `scheduled`, or `sent` on a card still open (the send is in flight): no interactive
  // options. While the server still says `scheduled` — even past 0:00 on this device's clock, which
  // may run ahead of the sweeper's — the line, "Cancelar" and "Responder agora" stay (the cancel can
  // still win), with "Enviando…" beside them once the clock ran out; only `sent` leaves "Enviando…"
  // alone (concierge memory spec 2026-09-26 §6/§8).
  const sending = auto?.status === 'sent';
  const counting = auto?.status === 'scheduled';
  if (counting || sending) {
    // `band: 'high'` (TER-642): similar enough to be sent at once — no timer, only the chance to cancel.
    const immediate = !paused && auto!.band === 'high';
    const left = paused ? pausedLeft : seconds;
    let line = autoAnswerLine(paused ? 'paused' : immediate ? 'immediate' : 'counting', {
      time: formatCountdown(left),
      answer: choiceAnswerLabel(question.payload, auto!.answer),
      description: choiceAnswerDescription(question.payload, auto!.answer),
      reason: autoAnswerReason(auto!),
    });
    if (auto!.by === 'memory') {
      // What backed it: a past decision by its id, or a concierge note by its ref (`note:<id>`, TER-642).
      const decisionIds = new Set(auto!.sources.filter((s) => s.kind === 'decision').map((s) => s.id));
      const refs = new Set(auto!.sources.map((s) => `${s.kind}:${s.id}`));
      const backs = (h: TabQuestionSuggestionItem) => (h.decision_id ? decisionIds.has(h.decision_id) : (h.sources ?? []).some((r) => refs.has(r)));
      const idx = items.findIndex((_, i) => hint.some((h) => h.question_index === i && backs(h)));
      const backing = idx === -1 ? undefined : hint.find((h) => h.question_index === idx && backs(h));
      if (backing) line += ` ${t('Fonte: {{source}}', { source: suggestionSourceSentence(items[idx]!, backing) })}`;
    }
    return (
      <View className="gap-2">
        {title}
        {sending ? (
          <AppText variant="muted">{t('Enviando…')}</AppText>
        ) : (
          <View className="gap-2">
            <AppText>{line}</AppText>
            {paused ? <AppText variant="muted">{t('A contagem só corre com o termhub em foco.')}</AppText> : null}
            <View className="flex-row gap-2">
              <View className="flex-1">
                <Button label={t('Cancelar')} variant="secondary" disabled={busy} onPress={() => onCancelAutoAnswer?.(question.id)} />
              </View>
              {immediate ? null : (
                <View className="flex-1">
                  <Button label={t('Responder agora')} disabled={busy} onPress={() => onAnswer(question.id, auto!.answer)} />
                </View>
              )}
            </View>
            {/* Never while paused (nothing is being sent), nor on an answer sent at once (it has no clock). */}
            {!paused && !immediate && seconds <= 0 ? <AppText variant="muted">{t('Enviando…')}</AppText> : null}
          </View>
        )}
      </View>
    );
  }
  const item = items[current]!;
  const typing = texts[current]!.trim() !== '';
  const answers = items.map((_, i) => (texts[i]!.trim() ? { selected: [], text: texts[i]!.trim() } : { selected: [...selected[i]!].sort((a, b) => a - b) }));
  const complete = answers.every((a) => 'text' in a || a.selected.length > 0);
  const suggestedUnseen = hint.some((h) => !viewed[h.question_index]);
  const answerDisabled = busy || !complete || suggestedUnseen;
  // TER-1319: another project's precedent pre-selected this card and the person kept it.
  const everywhere = offersEverywhere(hint, selected, texts);
  const show = (i: number) => {
    setCurrent(i);
    setViewed((prev) => prev.map((v, j) => v || j === i));
  };
  const toggle = (option: number) => {
    touched.current = true;
    setSelected((prev) => prev.map((s, j) => (j !== current ? s : item.multi_select ? (s.includes(option) ? s.filter((x) => x !== option) : [...s, option]) : [option])));
  };
  const currentHint = hint.find((s) => s.question_index === current);
  const forget = (h: TabQuestionSuggestionItem) => {
    touched.current = true;
    const clear = () => {
      setHint((prev) => prev.filter((s) => s !== h));
      setSelected((prev) => prev.map((s, j) => (j === h.question_index ? [] : s)));
      setTexts((prev) => prev.map((x, j) => (j === h.question_index ? '' : x)));
    };
    // An empty id (no decision behind the suggestion): forgetting only clears the pre-selection.
    const result = h.decision_id ? onForget?.(h.decision_id) : undefined;
    if (result) void result.then(clear, clear);
    else clear();
  };
  return (
    <View className="gap-2">
      {title}
      {items.length > 1 ? (
        <View accessibilityRole="tablist" className="flex-row flex-wrap gap-2">
          {items.map((it, i) => {
            const label = `${it.header || t('Pergunta {{n}}', { n: i + 1 })}${hint.some((h) => h.question_index === i) ? ` · ${t('sugerida')}` : ''}`;
            const selectedTab = i === current;
            return (
              <Pressable
                key={i}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: selectedTab }}
                onPress={() => show(i)}
                className={`rounded-xl px-4 py-3 ${selectedTab ? 'bg-app-accent' : 'border border-app-border bg-app-surface2'}`}
              >
                <AppText className={`font-semibold ${selectedTab ? 'text-white' : 'text-app-text'}`}>{label}</AppText>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <AppText>{item.question}</AppText>
      {item.options.map((o, oi) => {
        const checked = selected[current]!.includes(oi);
        return (
          <Pressable
            key={oi}
            accessibilityRole={item.multi_select ? 'checkbox' : 'radio'}
            accessibilityLabel={o.recommended ? t('{{label}}, recomendada', { label: o.label }) : o.label}
            accessibilityHint={o.description || undefined}
            accessibilityState={{ checked, disabled: busy || typing }}
            disabled={busy || typing}
            onPress={() => toggle(oi)}
            className={`gap-1 rounded-xl border p-3 ${checked ? 'border-app-accent' : 'border-app-border'}`}
          >
            <AppText>{`${checked ? '●' : '○'} ${o.label}`}</AppText>
            {o.recommended ? <AppText variant="muted">{t('Recomendada')}</AppText> : null}
            {o.description ? <AppText variant="muted">{o.description}</AppText> : null}
          </Pressable>
        );
      })}
      <TextInput
        accessibilityLabel={t('Outra resposta')}
        placeholder={t('Outra resposta')}
        value={texts[current]}
        maxLength={2000}
        editable={!busy}
        onChangeText={(value) => {
          touched.current = true;
          setTexts((prev) => prev.map((x, j) => (j === current ? value : x)));
        }}
        className={INPUT}
      />
      {currentHint ? (
        <View className="gap-1">
          <AppText variant="muted">{suggestionLine(item, currentHint)}</AppText>
          {/* No decision behind it (`decision_id: ""`: a concierge suggestion that cited none, or one backed
              by a note, TER-642): nothing to forget. */}
          {currentHint.decision_id ? (
            <Button label={t('Esquecer esta decisão')} variant="ghost" disabled={busy} onPress={() => forget(currentHint)} />
          ) : null}
        </View>
      ) : null}
      {everywhere ? (
        <View className="gap-1">
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button label={t('Responder')} onPress={() => onAnswer(question.id, { answers })} disabled={answerDisabled} />
            </View>
            <View className="flex-1">
              <Button label={t('Vale para todos os projetos')} variant="secondary" onPress={() => onAnswer(question.id, { answers }, { everywhere: true })} disabled={answerDisabled} />
            </View>
          </View>
          <AppText variant="muted">{t('Os próximos projetos usam esta resposta sem perguntar.')}</AppText>
        </View>
      ) : (
        <Button label={t('Responder')} onPress={() => onAnswer(question.id, { answers })} disabled={answerDisabled} />
      )}
      {auto?.status === 'failed' ? <AppText className="text-app-danger">{autoAnswerFailureText(auto.error_code)}</AppText> : null}
    </View>
  );
}

function PermissionBody({ question, busy, onAnswer, loadScreen }: Props & { question: Permission }) {
  const { t } = useTranslation();
  const open = question.status === 'open';
  const codex = question.payload.agent === 'codex';
  const [excerpt, setExcerpt] = useState<string | null>(null);
  // The dialog's own options (TER-995): one button each, so "don't ask again" or "auto mode" can be
  // chosen from the phone. Empty until the screen is read, or when it shows no menu this card can trust.
  const [options, setOptions] = useState<NonNullable<TTabQuestionScreenResponse['options']>>([]);
  // Expanded by default: the tool name alone does not say what is about to run.
  const [showing, setShowing] = useState(true);
  const [denying, setDenying] = useState(false);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void loadScreen(question.id).then((screen) => {
      if (!alive) return;
      setExcerpt(screen?.text ?? null);
      setOptions(screen?.options ?? []);
    });
    return () => {
      alive = false;
    };
  }, [open, question.id, loadScreen]);
  return (
    <View className="gap-2">
      <AppText>{permissionTitle(question)}</AppText>
      {!codex && question.payload.hint ? <AppText className="font-mono text-xs">{question.payload.hint}</AppText> : null}
      {codex ? (
        <View className="gap-1">
          {question.payload.question ? <AppText>{question.payload.question}</AppText> : null}
          <AppText variant="muted">{`«${question.payload.tool_name}»`}</AppText>
        </View>
      ) : null}
      {open && excerpt !== null ? <Button label={t('Tela da aba')} variant="ghost" onPress={() => setShowing((v) => !v)} /> : null}
      {open && showing && excerpt !== null ? <AppText className="font-mono text-xs">{excerpt}</AppText> : null}
      {open ? (
        <View className="gap-2">
          {options.length > 0 ? (
            <View accessibilityLabel={t('Opções da aba')} className="gap-2">
              {options.map((o) => (
                <Button
                  key={o.number}
                  label={`${o.number}. ${o.summary}`}
                  variant={o.highlight ? 'primary' : o.allow ? 'secondary' : 'danger'}
                  onPress={() => onAnswer(question.id, { allow: o.allow, option: { number: o.number, label: o.label } })}
                  disabled={busy}
                />
              ))}
            </View>
          ) : null}
          {/* "Permitir" and "Negar" stay as shortcuts: the dialog's first option, and Escape (its last). */}
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button label={t('Permitir')} onPress={() => onAnswer(question.id, { allow: true })} disabled={busy} />
            </View>
            <View className="flex-1">
              <Button label={t('Negar')} variant="danger" onPress={() => onAnswer(question.id, { allow: false })} disabled={busy} />
            </View>
          </View>
          <Button label={t('Negar e dizer…')} variant="secondary" onPress={() => setDenying(true)} disabled={busy} />
          {denying ? (
            <View className="gap-2">
              <TextInput accessibilityLabel={t('O que dizer à aba')} value={text} maxLength={2000} editable={!busy} onChangeText={setText} className={INPUT} />
              <Button label={t('Enviar')} variant="danger" onPress={() => onAnswer(question.id, { allow: false, text: text.trim() })} disabled={busy || !text.trim()} />
            </View>
          ) : null}
        </View>
      ) : (
        answerSummary(question).map((line, i) => <AppText key={i}>{line}</AppText>)
      )}
    </View>
  );
}
