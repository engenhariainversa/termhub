import { tk } from '../../../i18n';
import type { OrgChecklistKey, OrgChecklistStatus, OrgOnboardingStep } from '../../../lib/types';

/** TER-1269: the steps of the organization onboarding, in order. The last screen ("Pronto") is the checklist. */
export const STEPS: { key: OrgOnboardingStep; label: string; hint: string }[] = [
  { key: 'organization', label: tk('Organização'), hint: tk('Nome, domínios e papéis') },
  { key: 'project', label: tk('Primeiro projeto'), hint: tk('Repositório e chamados') },
  { key: 'accounts', label: tk('Contas'), hint: tk('IA e GitHub da organização') },
  { key: 'people', label: tk('Pessoas'), hint: tk('Convites e papéis') },
  { key: 'governance', label: tk('Governança'), hint: tk('Regras e aprovação') },
];

export const isStep = (v: string | null): v is OrgOnboardingStep => STEPS.some((s) => s.key === v);

export const CHECKLIST_LABEL: Record<OrgChecklistKey, string> = {
  domains: tk('Domínios de e-mail cadastrados'),
  project: tk('Um projeto na organização'),
  support: tk('Um projeto recebendo chamados'),
  ai_account: tk('Uma conta de IA da organização'),
  github: tk('Uma integração GitHub da organização'),
  people: tk('Mais alguém convidado'),
  governance: tk('Regras de governança revisadas'),
  triage: tk('Regras de triagem dos chamados'),
  portal: tk('Portal de chamados para os colaboradores'),
  dashboard: tk('Painel de chamados para quem aprova'),
};

export const STATUS_LABEL: Record<OrgChecklistStatus, string> = {
  done: tk('Feito'),
  missing: tk('Falta'),
  skipped: tk('Pulado'),
  available: tk('Disponível'),
};

/**
 * The real screen behind an "available" item (TER-1269 follow-up): the portal (TER-1248), the triage tab of the
 * organization's settings (TER-1249) and the ticket dashboard (TER-1250). The portal and the dashboard live outside
 * the app shell, so they are opened as plain links.
 */
export function screenPath(orgId: string, key: OrgChecklistKey): string | null {
  const id = encodeURIComponent(orgId);
  if (key === 'portal') return `/portal/${id}`;
  if (key === 'dashboard') return `/support/${id}`;
  if (key === 'triage') return `/settings/organizations?org=${id}&tab=triage`;
  return null;
}

export const onboardingPath = (orgId: string, step?: OrgOnboardingStep | 'done') => `/organizations/${encodeURIComponent(orgId)}/start${step ? `?step=${step}` : ''}`;
