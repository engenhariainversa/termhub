import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useOrganizations } from '@/features/feature-flags/viewmodel/useFeatureFlagsStore';
import { useSessionStore } from '@/features/session/viewmodel/useSessionStore';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/i18n/format';
import { api } from '@/services/api';
import type { TMeOrganization, TSupportDashboardTicket } from '@/services/api/contract';
import { mmkv } from '@/services/storage';
import { AppText, Banner, Button, Screen, Sheet } from '@/ui';
import { canApprove, canRefuse, CI_LABEL, CI_TONE, PR_STATE_LABEL, projectsOf, SEVERITY_LABEL, SEVERITY_ORDER, SEVERITY_TONE, SOURCE_LABEL, STATUS_ORDER, visibleTickets } from '../model/dashboard';
import { mayApprove, pickOrg, sortOrgs, TICKET_STATUS_LABEL, type StatusTone } from '../model/portal';
import { createSupportDashboardStore, type SupportDashboardStore } from '../viewmodel/createSupportDashboardStore';
import { Chips, StatusBadge, TONE_CLASS } from './support-portal-screen';

/** The organization the dashboard showed last, on this phone. */
const LAST_ORG_KEY = 'support.lastDashboardOrg';
/** The list is read again this often while the screen is open and the app in front (PRs and CI move on their own). */
const REFRESH_MS = 30_000;

function Tag({ label, tone }: { label: string; tone: StatusTone }) {
  const [border, text] = TONE_CLASS[tone].split(' ');
  return (
    <View className={`rounded-md border px-1.5 py-0.5 ${border}`}>
      <Text className={`text-xs ${text}`}>{label}</Text>
    </View>
  );
}

/** One filter row: "Todos" plus an option per value. */
function FilterRow({ label, all, options, value, onChange }: { label: string; all: string; options: { id: string; name: string }[]; value: string | null; onChange(v: string | null): void }) {
  return (
    <View className="gap-1">
      <AppText variant="label">{label}</AppText>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Chips label={label} items={[{ id: '', name: all }, ...options]} selected={value ?? ''} onSelect={(id) => onChange(id === '' ? null : id)} />
      </ScrollView>
    </View>
  );
}

function TicketCard({ ticket, store, onRefuse, focused = false }: { ticket: TSupportDashboardTicket; store: SupportDashboardStore; onRefuse(): void; focused?: boolean }) {
  const { t } = useTranslation();
  const busy = store((s) => s.busyId === ticket.id);
  const [why, setWhy] = useState(false);
  const opener = ticket.created_by ? t('aberto por {{name}} ({{email}})', { name: ticket.created_by.name, email: ticket.created_by.email }) : t('aberto por uma conta excluída');
  const meta = [ticket.card_ref, ticket.project?.name, formatDateTime(ticket.created_at)].filter(Boolean).join(' · ');
  const pull = ticket.pull;
  return (
    <View testID={`dashboard-ticket-${ticket.id}`} className={focused ? 'gap-2 rounded-xl border border-app-accent px-3 py-3' : 'gap-2 border-b border-app-border py-3'}>
      <View className="flex-row flex-wrap items-center gap-2">
        {ticket.severity ? <Tag label={t(SEVERITY_LABEL[ticket.severity])} tone={SEVERITY_TONE[ticket.severity]} /> : <Tag label={t('Sem triagem')} tone="muted" />}
        <StatusBadge status={ticket.status} />
      </View>
      <AppText className="font-semibold">{ticket.title}</AppText>
      <AppText variant="muted">{meta}</AppText>
      <AppText variant="muted">{opener}</AppText>
      {pull ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <AppText variant="muted">
            {t('PR #{{number}}', { number: pull.number })} · {t(PR_STATE_LABEL[pull.state])}
          </AppText>
          <Tag label={`${t(CI_LABEL[pull.ci_state])}${pull.ci_summary.total > 0 ? ` ${pull.ci_summary.passed}/${pull.ci_summary.total}` : ''}`} tone={CI_TONE[pull.ci_state]} />
        </View>
      ) : (
        <AppText variant="muted">{t('Sem PR ainda')}</AppText>
      )}
      {ticket.attachments.length > 0 ? <AppText variant="muted">{t('{{count}} anexos', { count: ticket.attachments.length })}</AppText> : null}
      {ticket.severity_reason ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: why }} onPress={() => setWhy(!why)}>
          <AppText variant="muted" className="text-app-accent">
            {t('Justificativa da triagem ({{source}})', { source: t(SOURCE_LABEL[ticket.triage_source ?? 'ai']) })}
          </AppText>
          {why ? <AppText className="pt-1 text-sm">{ticket.severity_reason}</AppText> : null}
        </Pressable>
      ) : null}
      {ticket.decision === 'approved' && ticket.decided_by && ticket.decided_at ? (
        <Text className="text-sm text-app-ok">{t('Aprovado por {{name}} em {{date}}. O merge segue o nível de autonomia do projeto.', { name: ticket.decided_by.name, date: formatDateTime(ticket.decided_at) })}</Text>
      ) : null}
      {ticket.decision === 'refused' ? (
        <Text className="text-sm text-app-danger">{t('Recusado por {{name}}: {{reason}}', { name: ticket.decided_by?.name ?? t('uma conta excluída'), reason: ticket.refusal_reason ?? '' })}</Text>
      ) : null}
      {canApprove(ticket) || canRefuse(ticket) ? (
        <View className="flex-row gap-2 pt-1">
          {canApprove(ticket) ? (
            <View className="flex-1">
              <Button label={t('Aprovar')} loading={busy} disabled={busy} onPress={() => void store.getState().approve(ticket.id)} />
            </View>
          ) : null}
          {canRefuse(ticket) ? (
            <View className="flex-1">
              <Button label={t('Recusar')} variant="secondary" disabled={busy} onPress={onRefuse} />
            </View>
          ) : null}
        </View>
      ) : null}
      {canApprove(ticket) && !pull ? <AppText variant="muted">{t('O PR ainda não foi aberto. Aprovar agora libera o merge assim que ele estiver pronto, dentro do nível de autonomia do projeto.')}</AppText> : null}
    </View>
  );
}

/** "Recusar chamado": the reason the collaborator reads in the portal (3 to 2000 characters). */
function RefuseSheet({ ticket, store, onClose }: { ticket: TSupportDashboardTicket | null; store: SupportDashboardStore; onClose(): void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const busy = store((s) => ticket !== null && s.busyId === ticket.id);
  useEffect(() => setReason(''), [ticket?.id]);
  const submit = async () => {
    if (!ticket) return;
    await store.getState().refuse(ticket.id, reason);
    onClose(); // a failure or a PR left open is said in the screen's notice
  };
  return (
    <Sheet open={ticket !== null} onClose={onClose} title={t('Recusar chamado')}>
      <View className="gap-3">
        <AppText variant="muted">{t('Recusar fecha o PR no GitHub, tira o card do trabalho automático e o move para concluído.')}</AppText>
        <TextInput
          testID="refuse-reason"
          accessibilityLabel={t('Motivo da recusa (quem abriu o chamado vê este texto no portal)')}
          placeholder={t('Motivo da recusa (quem abriu o chamado vê este texto no portal)')}
          value={reason}
          onChangeText={(v) => setReason(v.slice(0, 2000))}
          multiline
          textAlignVertical="top"
          className="min-h-24 rounded-xl border border-app-border bg-app-surface px-4 py-3 text-base text-app-text placeholder:text-app-muted"
        />
        <Button label={t('Recusar')} variant="danger" loading={busy} disabled={busy || reason.trim().length < 3} onPress={() => void submit()} />
        <Button label={t('Cancelar')} variant="ghost" onPress={onClose} />
      </View>
    </Sheet>
  );
}

/** `focusId`: the ticket a tapped push named (TER-1306), shown first and outlined. */
function OrgDashboard({ org, focusId }: { org: TMeOrganization; focusId?: string }) {
  const { t } = useTranslation();
  const store = useMemo(() => createSupportDashboardStore({ api, session: () => useSessionStore.getState(), orgId: org.id }), [org.id]);
  const s = store();
  const [refusing, setRefusing] = useState<TSupportDashboardTicket | null>(null);

  useEffect(() => {
    void store.getState().load();
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      timer ??= setInterval(() => void store.getState().load({ quiet: true }), REFRESH_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    start();
    const sub = AppState.addEventListener('change', (next) => (next === 'active' ? start() : stop()));
    return () => {
      stop();
      sub.remove();
    };
  }, [store]);

  const all = s.tickets.phase === 'ok' ? s.tickets.data : [];
  const visible = visibleTickets(all, s.filters);
  const focused = focusId ? visible.find((x) => x.id === focusId) : undefined;
  const shown = focused ? [focused, ...visible.filter((x) => x !== focused)] : visible;
  return (
    <>
      <ScrollView
        testID="support-dashboard"
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pb-10 pt-3"
        refreshControl={<RefreshControl refreshing={s.refreshing} onRefresh={() => void store.getState().load({ refresh: true })} />}
      >
        <FilterRow
          label={t('Status')}
          all={t('Todos')}
          options={STATUS_ORDER.map((id) => ({ id, name: t(TICKET_STATUS_LABEL[id]) }))}
          value={s.filters.status}
          onChange={(v) => s.setFilters({ status: v as typeof s.filters.status })}
        />
        <FilterRow
          label={t('Gravidade')}
          all={t('Todas')}
          options={SEVERITY_ORDER.map((id) => ({ id, name: t(SEVERITY_LABEL[id]) }))}
          value={s.filters.severity}
          onChange={(v) => s.setFilters({ severity: v as typeof s.filters.severity })}
        />
        {projectsOf(all).length > 1 ? <FilterRow label={t('Projeto')} all={t('Todos')} options={projectsOf(all)} value={s.filters.projectId} onChange={(v) => s.setFilters({ projectId: v })} /> : null}
        {s.notice ? <Banner tone={s.notice.tone} text={s.notice.text} /> : null}
        {s.tickets.phase === 'loading' ? <AppText variant="muted">{t('Carregando…')}</AppText> : null}
        {s.tickets.phase === 'error' ? <Banner tone="danger" text={s.tickets.text} /> : null}
        {s.tickets.phase === 'ok' && all.length === 0 ? <AppText variant="muted">{t('Nenhum chamado aberto nesta organização ainda.')}</AppText> : null}
        {s.tickets.phase === 'ok' && all.length > 0 && shown.length === 0 ? <AppText variant="muted">{t('Nenhum chamado com esses filtros.')}</AppText> : null}
        {shown.map((ticket) => (
          <TicketCard key={ticket.id} ticket={ticket} store={store} focused={ticket === focused} onRefuse={() => setRefusing(ticket)} />
        ))}
      </ScrollView>
      <RefuseSheet ticket={refusing} store={store} onClose={() => setRefusing(null)} />
    </>
  );
}

/**
 * The approvers' dashboard in the app (TER-1294, web TER-1250): every ticket of an organization where the person is
 * admin or approver, with severity, the triage's justification (folded), project, status, PR with CI and who opened
 * it; approve (with the PIN: it merges the PR within the project's autonomy level) or refuse with a reason. A
 * portal-only approver gets it as a tab (`standalone` false); anyone else opens it from Ajustes. A tapped "chamado
 * aguardando aprovação" push (TER-1306) opens it standalone with `?org=` (the organization to show) and `?ticket=`
 * (shown first, outlined).
 */
export function SupportDashboardScreen({ standalone = false }: { standalone?: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  const orgs = useOrganizations().filter(mayApprove);
  const [lastId, setLastId] = useState<string | null>(() => mmkv.getString(LAST_ORG_KEY) ?? null);
  const params = useLocalSearchParams<{ org?: string; ticket?: string }>();
  const pushedOrg = typeof params.org === 'string' && orgs.some((o) => o.id === params.org) ? params.org : null;
  const current = pickOrg(orgs, pushedOrg ?? lastId);
  const choose = (id: string) => {
    mmkv.set(LAST_ORG_KEY, id);
    setLastId(id);
    // picking another organization leaves the one a push opened
    if (params.org || params.ticket) router.setParams({ org: undefined, ticket: undefined });
  };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)'));

  return (
    <Screen padded={false} width="full">
      <View className="gap-2 border-b border-app-border px-2 py-2">
        <View className="flex-row items-center gap-2">
          {standalone ? <Button label={t('Voltar')} variant="ghost" onPress={goBack} /> : null}
          <AppText variant="title" className={`flex-1 text-xl ${standalone ? '' : 'px-2'}`} numberOfLines={1}>
            {t('Painel de chamados')}
          </AppText>
        </View>
        {orgs.length > 1 && current ? (
          <View className="px-2 pb-1">
            <Chips label={t('Organização')} items={sortOrgs(orgs)} selected={current.id} onSelect={choose} />
          </View>
        ) : current ? (
          <AppText variant="muted" className="px-2">
            {current.name}
          </AppText>
        ) : null}
      </View>
      {current ? (
        <OrgDashboard key={current.id} org={current} focusId={typeof params.ticket === 'string' && current.id === pushedOrg ? params.ticket : undefined} />
      ) : (
        <AppText variant="muted" className="px-4 pt-6">
          {t('Você não aprova chamados em nenhuma organização.')}
        </AppText>
      )}
    </Screen>
  );
}
