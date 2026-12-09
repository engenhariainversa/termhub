import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { SUPPORT_MAX_ATTACHMENTS } from '@termhub/mobile-api';
import { formatBytes } from '@/features/chat/viewmodel/attachments';
import { useOrganizations } from '@/features/feature-flags/viewmodel/useFeatureFlagsStore';
import { useSessionStore } from '@/features/session/viewmodel/useSessionStore';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/i18n/format';
import { api } from '@/services/api';
import type { SupportTicketStatus, TMeOrganization, TSupportTicket } from '@/services/api/contract';
import { mmkv } from '@/services/storage';
import { AppText, Banner, Button, Field, Screen } from '@/ui';
import { pickOrg, sortOrgs, TICKET_STATUS_LABEL, TICKET_STATUS_TONE, type StatusTone } from '../model/portal';
import { createSupportPortalStore, readyToSend, type SupportDraftFile, type SupportPortalStore } from '../viewmodel/createSupportPortalStore';
import { SupportAttachmentMenu } from './support-attachment-menu';

/** The organization the portal showed last, on this phone (wiped with the other stores on "Sair"). */
const LAST_ORG_KEY = 'support.lastOrg';

export const TONE_CLASS: Record<StatusTone, string> = {
  muted: 'border-app-border text-app-muted',
  accent: 'border-app-accent text-app-accent',
  warning: 'border-amber-500 text-amber-500',
  danger: 'border-app-danger text-app-danger',
  ok: 'border-app-ok text-app-ok',
};

export function StatusBadge({ status }: { status: SupportTicketStatus }) {
  const { t } = useTranslation();
  const cls = TONE_CLASS[TICKET_STATUS_TONE[status]];
  return (
    <View className={`rounded-md border px-1.5 py-0.5 ${cls.split(' ')[0]}`}>
      <Text className={`text-xs ${cls.split(' ')[1]}`}>{t(TICKET_STATUS_LABEL[status])}</Text>
    </View>
  );
}

/** Choice chips, as the Arquivos filters draw them: one selected at a time. */
export function Chips<T extends { id: string; name: string }>({ items, selected, onSelect, label }: { items: T[]; selected: string | null; onSelect(id: string): void; label: string }) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} className="flex-row flex-wrap gap-2">
      {items.map((item) => {
        const on = item.id === selected;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="radio"
            accessibilityLabel={item.name}
            accessibilityState={{ selected: on }}
            onPress={() => onSelect(item.id)}
            className={`rounded-xl px-3 py-2 ${on ? 'bg-app-accent' : 'border border-app-border bg-app-surface2'}`}
          >
            <Text className={`text-sm ${on ? 'font-semibold text-white' : 'text-app-text'}`}>{item.name}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function FileRow({ file, onRemove }: { file: SupportDraftFile; onRemove(): void }) {
  const { t } = useTranslation();
  const line =
    file.phase === 'failed' ? file.error : file.phase === 'uploading' ? t('Enviando… {{percent}}%', { percent: Math.round(file.progress * 100) }) : file.bytes !== null ? formatBytes(file.bytes) : t('Pronto');
  return (
    <View className="flex-row items-center gap-2 rounded-xl border border-app-border bg-app-surface px-3 py-2">
      <View className="flex-1">
        <AppText numberOfLines={1}>{file.name}</AppText>
        <Text className={`text-xs ${file.phase === 'failed' ? 'text-app-danger' : 'text-app-muted'}`}>{line}</Text>
      </View>
      <Button label={t('Remover')} variant="ghost" onPress={onRemove} />
    </View>
  );
}

function TicketRow({ ticket }: { ticket: TSupportTicket }) {
  const { t } = useTranslation();
  const meta = [ticket.card_ref, ticket.project?.name, formatDateTime(ticket.created_at)].filter(Boolean).join(' · ');
  return (
    <View testID={`ticket-${ticket.id}`} className="gap-1 border-b border-app-border py-3">
      <View className="flex-row items-start gap-2">
        <AppText className="flex-1 font-semibold">{ticket.title}</AppText>
        <StatusBadge status={ticket.status} />
      </View>
      <AppText variant="muted">{meta}</AppText>
      {ticket.status === 'refused' && ticket.refusal_reason ? (
        <Text className="text-sm text-app-danger">{t('Motivo da recusa: {{reason}}', { reason: ticket.refusal_reason })}</Text>
      ) : null}
      {ticket.attachments.length > 0 ? <AppText variant="muted">{t('{{count}} anexos', { count: ticket.attachments.length })}</AppText> : null}
    </View>
  );
}

function NewTicket({ store }: { store: SupportPortalStore }) {
  const { t } = useTranslation();
  const s = store();
  const [menu, setMenu] = useState(false);
  const room = SUPPORT_MAX_ATTACHMENTS - s.files.length;

  if (s.projects.phase === 'loading') return <AppText variant="muted">{t('Carregando…')}</AppText>;
  if (s.projects.phase === 'error') return <Banner tone="danger" text={s.projects.text} />;
  if (s.projects.data.length === 0) return <Banner tone="info" text={t('Nenhum projeto desta organização recebe chamados ainda. Fale com o admin da organização.')} />;

  return (
    <View className="gap-4">
      <View className="gap-1.5">
        <AppText variant="label">{t('Projeto')}</AppText>
        <Chips label={t('Projeto')} items={s.projects.data} selected={s.projectId} onSelect={(id) => s.setProjectId(id)} />
      </View>
      <Field label={t('Título')} value={s.title} onChangeText={(v) => s.setTitle(v.slice(0, 200))} placeholder={t('Resumo do problema')} testID="support-title" />
      <View className="gap-1.5">
        <AppText variant="label">{t('Descrição')}</AppText>
        <TextInput
          testID="support-description"
          accessibilityLabel={t('Descrição')}
          value={s.description}
          onChangeText={(v) => s.setDescription(v.slice(0, 10000))}
          placeholder={t('O que aconteceu, o que você esperava e como reproduzir')}
          multiline
          textAlignVertical="top"
          className="min-h-32 rounded-xl border border-app-border bg-app-surface px-4 py-3 text-base text-app-text placeholder:text-app-muted"
        />
      </View>
      <View className="gap-2">
        <AppText variant="label">{t('Anexos')}</AppText>
        {s.files.map((f) => (
          <FileRow key={f.key} file={f} onRemove={() => s.removeFile(f.key)} />
        ))}
        <Button label={t('Anexar')} variant="secondary" disabled={room <= 0} onPress={() => setMenu(true)} />
        <AppText variant="muted">{t('Fotos, vídeos, áudios ou qualquer arquivo. Até {{max}} por chamado.', { max: SUPPORT_MAX_ATTACHMENTS })}</AppText>
      </View>
      {s.error ? <Banner tone="danger" text={s.error} /> : null}
      {s.sent ? <Banner tone="info" text={s.sent} /> : null}
      <Button label={s.sending ? t('Enviando…') : t('Enviar chamado')} loading={s.sending} disabled={!readyToSend(s)} onPress={() => void s.submit()} />
      <SupportAttachmentMenu open={menu} room={room} onClose={() => setMenu(false)} onPicked={(files) => s.addFiles(files)} />
    </View>
  );
}

function OrgPortal({ org }: { org: TMeOrganization }) {
  const { t } = useTranslation();
  const store = useMemo(() => createSupportPortalStore({ api, session: () => useSessionStore.getState(), orgId: org.id }), [org.id]);
  const tickets = store((s) => s.tickets);
  const refreshing = store((s) => s.refreshing);

  useEffect(() => {
    void store.getState().load();
  }, [store]);

  return (
    <ScrollView
      testID="support-portal"
      className="flex-1"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-6 px-4 pb-10 pt-3"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void store.getState().load({ refresh: true })} />}
    >
      <View className="gap-3">
        <AppText variant="title" className="text-lg">
          {t('Abrir chamado')}
        </AppText>
        <NewTicket store={store} />
      </View>
      <View className="gap-1">
        <AppText variant="title" className="text-lg">
          {t('Meus chamados')}
        </AppText>
        {tickets.phase === 'loading' ? <AppText variant="muted">{t('Carregando…')}</AppText> : null}
        {tickets.phase === 'error' ? <Banner tone="danger" text={tickets.text} /> : null}
        {tickets.phase === 'ok' && tickets.data.length === 0 ? <AppText variant="muted">{t('Você ainda não abriu nenhum chamado nesta organização.')}</AppText> : null}
        {tickets.phase === 'ok' ? tickets.data.map((ticket) => <TicketRow key={ticket.id} ticket={ticket} />) : null}
      </View>
    </ScrollView>
  );
}

/**
 * The support portal in the app (TER-1281): an organization's form to open a ticket, with attachments from the
 * camera, the gallery, the microphone or the files, and the person's own tickets with their status (never the
 * triage's justification). A portal-only collaborator gets it as a tab (`standalone` false); anyone else opens it
 * from Ajustes, with a back button. Behind `organizations`: with it off the person has no organization here.
 */
export function SupportPortalScreen({ standalone = false }: { standalone?: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  const orgs = useOrganizations();
  const [lastId, setLastId] = useState<string | null>(() => mmkv.getString(LAST_ORG_KEY) ?? null);
  const current = pickOrg(orgs, lastId);
  const choose = (id: string) => {
    mmkv.set(LAST_ORG_KEY, id);
    setLastId(id);
  };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)'));

  return (
    <Screen padded={false} width="full">
      <View className="gap-2 border-b border-app-border px-2 py-2">
        <View className="flex-row items-center gap-2">
          {standalone ? <Button label={t('Voltar')} variant="ghost" onPress={goBack} /> : null}
          <AppText variant="title" className={`flex-1 text-xl ${standalone ? '' : 'px-2'}`} numberOfLines={1}>
            {t('Portal de suporte')}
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
        <OrgPortal key={current.id} org={current} />
      ) : (
        <AppText variant="muted" className="px-4 pt-6">
          {t('Você não faz parte de nenhuma organização.')}
        </AppText>
      )}
    </Screen>
  );
}
