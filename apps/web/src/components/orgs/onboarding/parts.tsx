import { useTranslation } from '../../../i18n';

/** Title and one paragraph at the top of each onboarding step (TER-1269). */
export function StepIntro({ title, text }: { title: string; text: string }) {
  return (
    <div className="space-y-1">
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      <p className="text-sm text-fg-muted">{text}</p>
    </div>
  );
}

/** What each organization role can do, shown where the organization is created and again in governance. */
export function RolesExplainer() {
  const { t } = useTranslation();
  const roles = [
    { name: t('Admin'), text: t('Gerencia membros, projetos, contas de IA, integrações e as regras da organização.') },
    { name: t('Aprovador'), text: t('Vê os chamados da organização e aprova ou recusa as correções que pararam no PR.') },
    { name: t('Colaborador'), text: t('Só abre chamados pelo portal e acompanha os próprios. Não vê terminais, board nem código.') },
  ];
  return (
    <dl className="grid gap-2 sm:grid-cols-3">
      {roles.map((r) => (
        <div key={r.name} className="rounded-lg border border-line bg-bg-2 p-3">
          <dt className="text-sm font-semibold text-fg">{r.name}</dt>
          <dd className="mt-1 text-xs text-fg-muted">{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A small tag for what depends on a part still being built (the support portal, TER-1248). */
export function SoonBadge() {
  const { t } = useTranslation();
  return <span className="rounded border border-accent/40 px-1.5 text-[11px] text-accent">{t('Em breve')}</span>;
}
