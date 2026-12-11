import { tk } from '../i18n';
import type { FeatureFlagKey } from './types';

/**
 * Configurações' sections in the settings sidebar's order, the resource that unlocks each and the
 * heading each sits under (spec 2026-09-23 app chrome §4). `resource: null` is a section every
 * signed-in user sees; Perfil is one, so `/settings` always has somewhere to land.
 */
export type SettingsSection = 'profile' | 'city' | 'account-security' | 'integrations' | 'api-tokens' | 'devices' | 'notifications' | 'whatsapp' | 'chat-grants' | 'ai' | 'hardware' | 'users' | 'waitlist' | 'contacts' | 'roles' | 'permissions' | 'uploads' | 'security' | 'feature-flags' | 'organizations';
export type SettingsGroupId = 'account' | 'admin';

export interface SettingsSectionInfo {
  key: SettingsSection;
  /** a pt-BR key: show it with t(section.label) */
  label: string;
  resource: string | null;
  group: SettingsGroupId;
  /** A section of a feature in test: hidden while the flag is off for the person. */
  flag?: FeatureFlagKey;
  /** Instance admins only: a role granted `resource` does not see it (the server answers 403 too). */
  adminOnly?: boolean;
}

/** The person's resolved flags (`user.features` from /auth/me); missing = off. */
export type SettingsFeatures = Partial<Record<FeatureFlagKey, boolean>> | undefined;

export const SETTINGS_SECTIONS: SettingsSectionInfo[] = [
  { key: 'profile', label: tk('Perfil'), resource: null, group: 'account' },
  { key: 'city', label: tk('Minha cidade'), resource: null, group: 'account' },
  { key: 'account-security', label: tk('Segurança'), resource: null, group: 'account' },
  { key: 'integrations', label: tk('Integrações'), resource: 'integrations', group: 'account' },
  { key: 'api-tokens', label: tk('Tokens de API'), resource: 'api_tokens', group: 'account' },
  { key: 'devices', label: tk('Aparelhos'), resource: 'devices', group: 'account' },
  { key: 'notifications', label: tk('Avisos'), resource: 'chat', group: 'account' },
  { key: 'whatsapp', label: tk('WhatsApp'), resource: 'integrations', group: 'account', flag: 'whatsapp' },
  { key: 'chat-grants', label: tk('Permissões do chat'), resource: 'chat', group: 'account' },
  { key: 'ai', label: tk('Contas de IA'), resource: 'ai_accounts', group: 'account' },
  // TER-1247: every signed-in person (a collaborator has no grant); the server gates by membership
  { key: 'organizations', label: tk('Organizações'), resource: null, group: 'account', flag: 'organizations' },
  { key: 'hardware', label: tk('Hardware'), resource: 'hardware', group: 'account' },
  { key: 'users', label: tk('Usuários'), resource: 'users', group: 'admin' },
  { key: 'waitlist', label: tk('Waitlist'), resource: 'waitlist', group: 'admin' },
  { key: 'contacts', label: tk('Contatos de empresas'), resource: 'waitlist', group: 'admin', adminOnly: true },
  { key: 'roles', label: tk('Roles'), resource: 'roles', group: 'admin' },
  { key: 'permissions', label: tk('Permissões'), resource: 'roles', group: 'admin' },
  { key: 'uploads', label: tk('Arquivos'), resource: 'uploads', group: 'admin' },
  { key: 'security', label: tk('Auditoria'), resource: 'security_events', group: 'admin' },
  { key: 'feature-flags', label: tk('Recursos em teste'), resource: 'feature_flags', group: 'admin' },
];

/** where `/settings` lands, and where an address this role cannot open falls back to */
export const DEFAULT_SETTINGS_SECTION: SettingsSection = 'profile';

const GROUP_LABEL: Record<SettingsGroupId, string> = { account: tk('Conta'), admin: tk('Administração') };

export function visibleSettingsSections(can: (resource: string) => boolean, features?: SettingsFeatures, isAdmin = false): SettingsSectionInfo[] {
  return SETTINGS_SECTIONS.filter((s) => (s.resource === null || can(s.resource)) && (!s.flag || features?.[s.flag] === true) && (!s.adminOnly || isAdmin));
}

/** The visible sections under their headings; a heading with nothing visible under it is left out. */
export function settingsGroups(can: (resource: string) => boolean, features?: SettingsFeatures, isAdmin = false): { id: SettingsGroupId; label: string; sections: SettingsSectionInfo[] }[] {
  const visible = visibleSettingsSections(can, features, isAdmin);
  return (Object.keys(GROUP_LABEL) as SettingsGroupId[])
    .map((id) => ({ id, label: GROUP_LABEL[id], sections: visible.filter((s) => s.group === id) }))
    .filter((g) => g.sections.length > 0);
}
