import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, FlatList, Linking, Pressable, Switch, TextInput, View } from 'react-native';
import type { TChatDecision, TConciergeNote, TLessonItem } from '@/services/api/contract';
import { TERMHUB_URL } from '@/services/api/config';
import { AppText, Banner, Button, EmptyState, Field, Screen } from '@/ui';
import { ContextLimitCard } from './context-limit-card';
import { useChatMemoryStore } from '../viewmodel/useChatMemoryStore';
import { MemoryRulesSection } from './memory-rules-section';
import { t, tk, useTranslation } from '@/i18n';
import { formatDate } from '@/i18n/format';
import { MemoryStatusControls, MemoryStatusLine } from './memory-status-controls';

const fmtDate = (iso: string) => formatDate(iso);

/** "Lições" (spec 2026-09-27 failure lessons §6/§8): labels for `evidence` (pt-BR keys, verbatim from the
 * binding clarifications; translated where shown) — the mobile twin of `ChatMemoryPage`'s `EVIDENCE_LABEL`. */
const EVIDENCE_LABEL: Record<TLessonItem['evidence'], string> = { observed: tk('observada'), fixed: tk('corrigida'), confirmed: tk('confirmada') };

/** "arquivo <path>" for a file-origin lesson, "anotação do projeto" for a note-origin one, "ai-memory
 * de <máquina>: <path>" for a deliberate ai-memory page (TER-1021) — verbatim, copied from
 * `ChatMemoryPage`'s `originText`. */
function originText(l: TLessonItem): string {
  if (l.ai_memory) return t('ai-memory de {{machine}}: {{path}}', { machine: l.ai_memory.machine_name ?? '?', path: l.path ?? '' });
  return l.origin === 'file' ? t('arquivo {{path}}', { path: l.path ?? '' }) : t('anotação do projeto');
}

/** "Abrir origem" (binding clarifications): the PR link when `pr` is set; else the card, built as
 * the web app's own `/project/<ref>` URL (`TERMHUB_URL`, the same host the web app is served from)
 * since the phone has no in-app card screen to navigate to; `null` — a note-origin lesson with
 * neither — hides the action, as the app has no project notes screen either. */
function lessonSourceHref(l: TLessonItem): string | null {
  if (l.pr) return l.pr;
  if (l.card) return `${TERMHUB_URL}/project/${l.card}`;
  return null;
}

/** One decision's answer, as the list shows it: the picked labels, or the free text (chat decision
 * memory spec 2026-09-26 §4.6 — `answer.text` and `answer.labels` are mutually meaningful, never
 * both at once). Copied from `apps/web/src/pages/ChatMemoryPage.tsx`'s `answerText`. */
function answerText(d: TChatDecision): string {
  return d.answer.text ?? d.answer.labels.join(', ');
}

function DecisionRow({ decision, forgetting, onForget }: { decision: TChatDecision; forgetting: boolean; onForget(): void }) {
  const { t } = useTranslation();
  return (
    <View className="gap-1 rounded-xl border border-app-border bg-app-surface2 p-4">
      <AppText className={`font-semibold ${decision.status === 'current' ? '' : 'line-through text-app-muted'}`}>{decision.question}</AppText>
      <AppText variant="muted">{`→ ${answerText(decision)}`}</AppText>
      <AppText variant="muted" className="text-xs">
        {`${decision.project_name ?? t('sem projeto')} · ${fmtDate(decision.created_at)} · ${t('sugerida {{n}}×', { n: decision.suggested_count })} · ${t('aceita {{n}}×', { n: decision.accepted_count })}`}
      </AppText>
      <MemoryStatusLine status={decision.status} supersededBy={decision.superseded_by} />
      <MemoryStatusControls kind="decision" id={decision.id} status={decision.status} />
      <Button label={t('Esquecer')} variant="ghost" disabled={forgetting} onPress={onForget} />
    </View>
  );
}

/** "Anotações do concierge" (spec D12/§8): one `record_decision` note, as the list shows it — the
 * mobile twin of `ChatMemoryPage`'s row. TER-1319 (owner profile): "Todos os projetos" on a note that
 * holds everywhere, the action that moves it between every project and its own, and "Editar" its decision. */
function NoteRow({ note, forgetting, onForget }: { note: TConciergeNote; forgetting: boolean; onForget(): void }) {
  const { t } = useTranslation();
  const editingNoteId = useChatMemoryStore((s) => s.editingNoteId);
  const editNote = useChatMemoryStore((s) => s.editNote);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.decision);
  const busy = editingNoteId !== null;
  const everywhere = note.scope === 'user';
  const save = async () => {
    const decision = draft.trim();
    if (!decision) return;
    if (decision === note.decision) return setEditing(false);
    if (await editNote(note.id, { decision })) setEditing(false);
  };
  return (
    <View testID={`note-${note.id}`} className="gap-1 rounded-xl border border-app-border bg-app-surface2 p-4">
      <AppText className={`font-semibold ${note.status === 'current' ? '' : 'line-through text-app-muted'}`}>{note.question}</AppText>
      {everywhere ? (
        <View className="self-start rounded-full border border-app-accent px-2 py-0.5">
          <AppText className="text-xs text-app-accent">{t('Todos os projetos')}</AppText>
        </View>
      ) : null}
      {editing ? (
        <View className="gap-2">
          <TextInput
            accessibilityLabel={t('Decisão')}
            value={draft}
            onChangeText={setDraft}
            maxLength={1000}
            multiline
            editable={!busy}
            testID={`note-edit-${note.id}`}
            className="rounded-xl border border-app-border bg-app-surface px-4 py-3 text-base text-app-text"
          />
          <View className="flex-row flex-wrap items-center gap-3">
            <Button label={t('Salvar')} disabled={busy || !draft.trim()} onPress={() => void save()} />
            <Button label={t('Cancelar')} variant="ghost" disabled={busy} onPress={() => setEditing(false)} />
          </View>
        </View>
      ) : (
        <AppText variant="muted">{`→ ${note.decision}`}</AppText>
      )}
      <AppText variant="muted" className="text-xs">
        {`${note.reason} · ${note.project_name ?? t('sem projeto')} · ${fmtDate(note.created_at)}`}
      </AppText>
      <MemoryStatusLine status={note.status} supersededBy={note.superseded_by} />
      <MemoryStatusControls kind="note" id={note.id} status={note.status} />
      <View className="flex-row flex-wrap items-center gap-3">
        {everywhere ? (
          // Back to its own project only: a note with none would hold nowhere.
          note.project_id ? <Button label={t('Só neste projeto')} variant="ghost" disabled={busy} onPress={() => void editNote(note.id, { scope: 'project' })} /> : null
        ) : (
          <Button label={t('Valer para todos os projetos')} variant="ghost" disabled={busy} onPress={() => void editNote(note.id, { scope: 'user' })} />
        )}
        {editing ? null : (
          <Button
            label={t('Editar')}
            variant="ghost"
            disabled={busy}
            onPress={() => {
              setDraft(note.decision);
              setEditing(true);
            }}
          />
        )}
        <Button label={t('Esquecer')} variant="ghost" disabled={forgetting} onPress={onForget} />
      </View>
    </View>
  );
}

/** "Todas" / "Perfil" over the concierge notes (TER-1319): the profile is the notes that hold in every project. */
function NotesFilter({ value, onChange }: { value: 'all' | 'user'; onChange(next: 'all' | 'user'): void }) {
  const { t } = useTranslation();
  const options: { key: 'all' | 'user'; label: string }[] = [
    { key: 'all', label: t('Todas') },
    { key: 'user', label: t('Perfil') },
  ];
  return (
    <View className="gap-1">
      <View accessibilityRole="tablist" className="flex-row gap-2">
        {options.map((o) => {
          const selected = o.key === value;
          return (
            <Pressable
              key={o.key}
              accessibilityRole="tab"
              accessibilityLabel={o.label}
              accessibilityState={{ selected }}
              onPress={() => onChange(o.key)}
              className={`rounded-xl px-4 py-2 ${selected ? 'bg-app-accent' : 'border border-app-border bg-app-surface2'}`}
            >
              <AppText className={`font-semibold ${selected ? 'text-white' : 'text-app-text'}`}>{o.label}</AppText>
            </Pressable>
          );
        })}
      </View>
      {value === 'user' ? <AppText variant="muted" className="text-xs">{t('Regras que valem em todos os projetos')}</AppText> : null}
    </View>
  );
}

/** "Lições" (spec 2026-09-27 failure lessons §6/§8): one `lesson` item, as the list shows it — the
 * mobile twin of `ChatMemoryPage`'s row. "Verificar"/"Desfazer verificação" is one button, the
 * direction decided by the row's own current state; "Abrir origem" is hidden when
 * `lessonSourceHref` has nothing to open. */
function LessonRow({
  lesson,
  verifying,
  forgetting,
  onToggleVerified,
  onForget,
}: {
  lesson: TLessonItem;
  verifying: boolean;
  forgetting: boolean;
  onToggleVerified(): void;
  onForget(): void;
}) {
  const { t } = useTranslation();
  const href = lessonSourceHref(lesson);
  return (
    <View className="gap-1 rounded-xl border border-app-border bg-app-surface2 p-4">
      <AppText className="font-semibold">{lesson.title}</AppText>
      <AppText variant="muted">{lesson.excerpt}</AppText>
      <AppText variant="muted" className="text-xs">
        {`${lesson.project?.name ?? t('sem projeto')} · ${originText(lesson)} · ${t(EVIDENCE_LABEL[lesson.evidence])} · ${fmtDate(lesson.created_at)}${lesson.verified ? ` · ${t('verificada')}` : ''}`}
      </AppText>
      <View className="flex-row flex-wrap items-center gap-3">
        <Button label={lesson.verified ? t('Desfazer verificação') : t('Verificar')} variant="ghost" disabled={verifying} onPress={onToggleVerified} />
        <Button label={t('Esquecer')} variant="ghost" disabled={forgetting} onPress={onForget} />
        {href ? <Button label={t('Abrir origem')} variant="ghost" onPress={() => void Linking.openURL(href)} /> : null}
      </View>
    </View>
  );
}

/**
 * "Memória do chat" (chat decision memory spec 2026-09-26 §5.2), route `/chat-memory`, reached from
 * a row in Ajustes: the switch, a search field and the list of remembered decisions, paginated —
 * the mobile twin of the web's `ChatMemoryPage`. "Esquecer" confirms with a native `Alert.alert`
 * (the web asks `window.confirm`); no PIN either way, consistent with TER-56's cards. Each decision
 * and note also shows its status and "Desatualizada" / "Errada" / "Substituída por…" (TER-1013).
 */
export function ChatMemoryScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const memory = useChatMemoryStore((s) => s.memory);
  const decisions = useChatMemoryStore((s) => s.decisions);
  const cursor = useChatMemoryStore((s) => s.cursor);
  const q = useChatMemoryStore((s) => s.q);
  const loadingMore = useChatMemoryStore((s) => s.loadingMore);
  const switching = useChatMemoryStore((s) => s.switching);
  const forgettingId = useChatMemoryStore((s) => s.forgettingId);
  const error = useChatMemoryStore((s) => s.error);
  const load = useChatMemoryStore((s) => s.load);
  const search = useChatMemoryStore((s) => s.search);
  const loadMore = useChatMemoryStore((s) => s.loadMore);
  const toggle = useChatMemoryStore((s) => s.toggle);
  const setAutodecide = useChatMemoryStore((s) => s.setAutodecide);
  const setCodexReplies = useChatMemoryStore((s) => s.setCodexReplies);
  const setClientContext = useChatMemoryStore((s) => s.setClientContext);
  const setContextLimit = useChatMemoryStore((s) => s.setContextLimit);
  const forget = useChatMemoryStore((s) => s.forget);
  const cancel = useChatMemoryStore((s) => s.cancel);
  const notes = useChatMemoryStore((s) => s.notes);
  const notesCursor = useChatMemoryStore((s) => s.notesCursor);
  const loadingMoreNotes = useChatMemoryStore((s) => s.loadingMoreNotes);
  const forgettingNoteId = useChatMemoryStore((s) => s.forgettingNoteId);
  const notesError = useChatMemoryStore((s) => s.notesError);
  const loadNotes = useChatMemoryStore((s) => s.loadNotes);
  const loadMoreNotes = useChatMemoryStore((s) => s.loadMoreNotes);
  const forgetNote = useChatMemoryStore((s) => s.forgetNote);
  const notesFilter = useChatMemoryStore((s) => s.notesFilter);
  const setNotesFilter = useChatMemoryStore((s) => s.setNotesFilter);
  // "Lições" (spec 2026-09-27 failure lessons §6/§8): its own search box and pagination,
  // independent of both lists above.
  const lessons = useChatMemoryStore((s) => s.lessons);
  const lessonsCursor = useChatMemoryStore((s) => s.lessonsCursor);
  const lessonsQ = useChatMemoryStore((s) => s.lessonsQ);
  const loadingMoreLessons = useChatMemoryStore((s) => s.loadingMoreLessons);
  const verifyingLessonId = useChatMemoryStore((s) => s.verifyingLessonId);
  const forgettingLessonId = useChatMemoryStore((s) => s.forgettingLessonId);
  const lessonsError = useChatMemoryStore((s) => s.lessonsError);
  const lessonsNote = useChatMemoryStore((s) => s.lessonsNote);
  const loadLessons = useChatMemoryStore((s) => s.loadLessons);
  const searchLessons = useChatMemoryStore((s) => s.searchLessons);
  const loadMoreLessons = useChatMemoryStore((s) => s.loadMoreLessons);
  const toggleLessonVerified = useChatMemoryStore((s) => s.toggleLessonVerified);
  const forgetLesson = useChatMemoryStore((s) => s.forgetLesson);

  useEffect(() => {
    void load();
    // "Anotações do concierge" and "Lições" read on their own, independent of the search box above
    // — same as the web page's own effects for `api.chatNotes()`/`api.chat.lessons.list()`.
    void loadNotes();
    void loadLessons();
    // The store is a singleton that outlives this screen: leaving before a debounced search fires,
    // or while one is already in flight, must not let it land later and clobber the next visit's
    // own fresh `load()` — `cancel()` (createChatMemoryStore.ts) guards exactly that.
    return () => cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)'));

  const confirmForget = (d: TChatDecision) => {
    Alert.alert(t('Esquecer esta decisão?'), `«${d.question}»`, [
      { text: t('Cancelar'), style: 'cancel' },
      { text: t('Esquecer'), style: 'destructive', onPress: () => void forget(d.id) },
    ]);
  };

  const confirmForgetNote = (n: TConciergeNote) => {
    Alert.alert(t('Esquecer esta anotação?'), `«${n.question}»`, [
      { text: t('Cancelar'), style: 'cancel' },
      { text: t('Esquecer'), style: 'destructive', onPress: () => void forgetNote(n.id) },
    ]);
  };

  /** "Esquecer esta lição?" verbatim (binding clarifications) — the mobile twin of the web's
   * `window.confirm('Esquecer esta lição?')`. */
  const confirmForgetLesson = (l: TLessonItem) => {
    Alert.alert(t('Esquecer esta lição?'), `«${l.title}»`, [
      { text: t('Cancelar'), style: 'cancel' },
      { text: t('Esquecer'), style: 'destructive', onPress: () => void forgetLesson(l.id) },
    ]);
  };

  return (
    <Screen padded={false}>
      <View className="flex-row items-center gap-2 border-b border-app-border px-2 py-2">
        <Button label={t('Voltar')} variant="ghost" onPress={goBack} />
        <AppText variant="title" className="flex-1 text-xl">
          {t('Memória do chat')}
        </AppText>
      </View>
      <View className="gap-3 px-6 pb-2 pt-4">
        <AppText variant="muted">
          {t('O que o concierge lembra das suas respostas anteriores, para sugerir a mesma resposta quando uma aba perguntar de novo.')}
        </AppText>
        {memory?.available === false ? (
          <AppText variant="muted">{t('Sugestões indisponíveis neste servidor')}</AppText>
        ) : memory ? (
          <>
            <View className="flex-row items-center justify-between gap-3 rounded-xl border border-app-border bg-app-surface2 p-3">
              <AppText className="flex-1">{t('Sugerir respostas com base nas minhas decisões')}</AppText>
              <Switch accessibilityLabel={t('Sugerir respostas com base nas minhas decisões')} value={memory.enabled} disabled={switching} onValueChange={() => void toggle()} />
            </View>
            <View className="gap-1 rounded-xl border border-app-border bg-app-surface2 p-3">
              <View className="flex-row items-center justify-between gap-3">
                <AppText className="flex-1">{t('Responder sozinho quando houver precedente')}</AppText>
                <Switch accessibilityLabel={t('Responder sozinho quando houver precedente')} value={memory.autodecide} onValueChange={(v) => void setAutodecide(v)} />
              </View>
              <AppText variant="muted" className="text-xs">
                {t('Quando a resposta repetir uma decisão sua recente, o concierge espera 60 segundos antes de responder por você, dando tempo de cancelar.')}
              </AppText>
            </View>
          </>
        ) : null}
        {/* Not tied to embeddings (`available`): the Codex reply card needs no precedent search. */}
        {memory ? (
          <View className="gap-1 rounded-xl border border-app-border bg-app-surface2 p-3">
            <View className="flex-row items-center justify-between gap-3">
              <AppText className="flex-1">{t('Responder perguntas do Codex pelo chat')}</AppText>
              <Switch accessibilityLabel={t('Responder perguntas do Codex pelo chat')} value={memory.codex_replies} onValueChange={(v) => void setCodexReplies(v)} />
            </View>
            <AppText variant="muted" className="text-xs">
              {t('Quando o Codex termina o turno com uma pergunta, abre um card no chat para você responder sem ir até a aba.')}
            </AppText>
          </View>
        ) : null}
        {/* TER-1088: where the person writes from; not tied to embeddings either. */}
        {memory ? (
          <View className="gap-1 rounded-xl border border-app-border bg-app-surface2 p-3">
            <View className="flex-row items-center justify-between gap-3">
              <AppText className="flex-1">{t('Contar ao chat de onde estou falando')}</AppText>
              <Switch accessibilityLabel={t('Contar ao chat de onde estou falando')} value={memory.client_context ?? true} onValueChange={(v) => void setClientContext(v)} />
            </View>
            <AppText variant="muted" className="text-xs">
              {t('Cada mensagem leva ao concierge se você está na web ou no app, no celular ou no computador, e se está na mesma rede de alguma máquina sua, para ele não precisar perguntar. O IP fica só em memória no servidor.')}
            </AppText>
          </View>
        ) : null}
        {/* TER-1038: the chat's context meter limit; not tied to embeddings either. */}
        {memory ? <ContextLimitCard limit={memory.context_limit ?? null} onSave={setContextLimit} /> : null}
        <Field label={t('Buscar')} value={q} onChangeText={search} placeholder={t('pergunta, resposta ou projeto')} testID="chat-memory-search" />
        {error ? <Banner tone="danger" text={error} /> : null}
      </View>
      {/* One scrolling region for both lists (design mirrors `ChatMemoryPage`'s single page): the
       * notes section always rides in the decisions `FlatList`'s footer, so it shows up whichever
       * state the decisions list itself is in (loading, empty or a page of rows). */}
      <FlatList
        data={decisions ?? []}
        keyExtractor={(d) => d.id}
        contentContainerClassName="gap-3 px-6 pb-6"
        renderItem={({ item }) => <DecisionRow decision={item} forgetting={forgettingId === item.id} onForget={() => confirmForget(item)} />}
        ListEmptyComponent={
          decisions === null ? (
            <View className="items-center justify-center py-6">
              <AppText variant="muted">{t('Carregando…')}</AppText>
            </View>
          ) : (
            <EmptyState title={t('Nenhuma decisão lembrada')} hint={t('Suas respostas às perguntas das abas aparecem aqui.')} />
          )
        }
        ListFooterComponent={
          <View className="gap-3">
            {cursor ? <Button label={loadingMore ? t('Carregando…') : t('Carregar mais')} variant="ghost" disabled={loadingMore} onPress={() => void loadMore()} /> : null}
            <MemoryRulesSection />
            <View className="gap-3 pt-6">
              <AppText variant="title" className="text-base">
                {t('Anotações do concierge')}
              </AppText>
              <AppText variant="muted">{t('Decisões que o concierge registrou por conta própria, com o motivo que deu para cada uma.')}</AppText>
              <NotesFilter value={notesFilter} onChange={(f) => void setNotesFilter(f)} />
              {notesError ? <Banner tone="danger" text={notesError} /> : null}
              {notes === null ? (
                <AppText variant="muted">{t('Carregando…')}</AppText>
              ) : notes.length === 0 ? (
                <AppText variant="muted">{notesFilter === 'user' ? t('Nenhuma regra vale em todos os projetos ainda.') : t('Nenhuma anotação ainda.')}</AppText>
              ) : (
                <View className="gap-3">
                  {notes.map((n) => (
                    <NoteRow key={n.id} note={n} forgetting={forgettingNoteId === n.id} onForget={() => confirmForgetNote(n)} />
                  ))}
                </View>
              )}
              {notesCursor ? (
                <Button label={loadingMoreNotes ? t('Carregando…') : t('Carregar mais anotações')} variant="ghost" disabled={loadingMoreNotes} onPress={() => void loadMoreNotes()} />
              ) : null}
            </View>
            <View className="gap-3 pt-6">
              <AppText variant="title" className="text-base">
                {t('Lições')}
              </AppText>
              <AppText variant="muted">
                {t('Erros que já aconteceram — de arquivos docs/lessons e de anotações do projeto — para o concierge não repetir.')}
              </AppText>
              <Field label={t('Buscar lições')} value={lessonsQ} onChangeText={searchLessons} placeholder={t('sintoma, projeto ou arquivo')} testID="chat-memory-lessons-search" />
              {lessonsError ? <Banner tone="danger" text={lessonsError} /> : null}
              {lessonsNote ? <AppText variant="muted">{lessonsNote}</AppText> : null}
              {lessons === null ? (
                <AppText variant="muted">{t('Carregando…')}</AppText>
              ) : lessons.length === 0 ? (
                <AppText variant="muted">{t('Nenhuma lição ainda.')}</AppText>
              ) : (
                <View className="gap-3">
                  {lessons.map((l) => (
                    <LessonRow
                      key={l.id}
                      lesson={l}
                      verifying={verifyingLessonId === l.id}
                      forgetting={forgettingLessonId === l.id}
                      onToggleVerified={() => void toggleLessonVerified(l.id, l.verified)}
                      onForget={() => confirmForgetLesson(l)}
                    />
                  ))}
                </View>
              )}
              {lessonsCursor ? (
                <Button label={loadingMoreLessons ? t('Carregando…') : t('Carregar mais lições')} variant="ghost" disabled={loadingMoreLessons} onPress={() => void loadMoreLessons()} />
              ) : null}
            </View>
          </View>
        }
      />
    </Screen>
  );
}
