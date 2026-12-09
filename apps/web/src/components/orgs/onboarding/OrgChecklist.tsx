import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../lib/api';
import type { OrgChecklistStatus, OrgOnboarding } from '../../../lib/types';
import { useTranslation } from '../../../i18n';
import { CHECKLIST_LABEL, onboardingPath, screenPath, STATUS_LABEL } from './steps';

const MARK: Record<OrgChecklistStatus, string> = { done: '✓', missing: '○', skipped: '–', available: '→' };
const TONE: Record<OrgChecklistStatus, string> = { done: 'text-ok', missing: 'text-fg-dim', skipped: 'text-fg-dim', available: 'text-accent' };

/** The "ready" list of an organization (TER-1269): what is done, missing or skipped, and the ticket screens to open. */
export function ChecklistItems({ view, linkSteps }: { view: OrgOnboarding; linkSteps?: boolean }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-1.5">
      {view.checklist.items.map((item) => (
        <li key={item.key} className="flex items-center gap-2 text-sm">
          <span aria-hidden className={`w-4 text-center ${TONE[item.status]}`}>
            {MARK[item.status]}
          </span>
          {item.status === 'available' && screenPath(view.organization.id, item.key) ? (
            <a href={screenPath(view.organization.id, item.key)!} className="text-fg hover:underline">
              {t(CHECKLIST_LABEL[item.key])}
            </a>
          ) : linkSteps && item.status !== 'done' ? (
            <Link to={onboardingPath(view.organization.id, item.step)} className="text-fg hover:underline">
              {t(CHECKLIST_LABEL[item.key])}
            </Link>
          ) : (
            <span className={item.status === 'done' ? 'text-fg-muted' : 'text-fg'}>{t(CHECKLIST_LABEL[item.key])}</span>
          )}
          <span className={`rounded border border-line px-1.5 text-[11px] ${TONE[item.status]}`}>{t(STATUS_LABEL[item.status])}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The checklist on the organization's panel (Configurações → Organizações), for its admins: how far the
 * organization is from ready and a way back into the walkthrough. Quiet when it cannot load.
 */
export function OrgChecklist({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const [view, setView] = useState<OrgOnboarding | null>(null);

  useEffect(() => {
    let live = true;
    api.orgs
      .onboarding(orgId)
      .then((v) => live && setView(v))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [orgId]);

  if (!view) return null;
  const missing = view.checklist.items.filter((i) => i.status === 'missing').length;
  return (
    <section aria-labelledby="org-checklist" className="space-y-3 rounded-lg border border-line bg-bg-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="org-checklist" className="text-sm font-semibold text-fg">
          {view.checklist.ready ? t('A organização está pronta') : t('Falta pouco para a organização ficar pronta')}
        </h2>
        <Link to={onboardingPath(orgId, view.checklist.next_step ?? 'done')} className="btn-ghost text-xs">
          {missing > 0 ? t('Continuar o passo a passo') : t('Abrir o passo a passo')}
        </Link>
      </div>
      <ChecklistItems view={view} linkSteps />
    </section>
  );
}
