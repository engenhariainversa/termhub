import { useTranslation } from '../i18n';
import { useAppUpdateAvailable } from '../lib/app-update';

/**
 * "A new version of termhub is live · Reload" at the foot of the sidebar, once a deploy happened after this
 * tab loaded (lib/app-update.ts). Reloading is the person's call: a half-typed message or form would be
 * lost, so nothing reloads by itself. Terminals survive it (their tmux sessions live on the machines).
 */
export function AppUpdateNotice({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  const available = useAppUpdateAvailable();
  if (!available) return null;
  return (
    <div role="status" className={`flex items-center gap-2 text-[11px] text-accent ${className}`}>
      <span className="min-w-0 flex-1">{t('Há uma versão nova do termhub.')}</span>
      <button type="button" className="shrink-0 rounded px-1 font-medium underline hover:bg-bg-3" onClick={() => location.reload()}>
        {t('Recarregar')}
      </button>
    </div>
  );
}
