import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { t, useTranslation } from '@/i18n';
import { AppText, Button, PinInput, Sheet } from '@/ui';
import { attemptsSuffix } from '../model/messages';
import type { SessionState } from '../model/session.types';
import { useSessionStore } from '../viewmodel/useSessionStore';

const PIN_LENGTH = 6;

function titleOf(prompt: SessionState['pinPrompt']): string {
  if (prompt?.title) return prompt.title;
  if (prompt?.decision === 'approve_tab') return t('Permitir sempre nesta aba');
  if (prompt?.decision === 'approve_project') return t('Permitir sempre neste projeto');
  if (prompt?.decision === 'approve_tab_terminal') return t('Liberar teclas e shell nesta aba');
  if (prompt?.decision === 'approve_project_all') return t('Liberar tudo neste projeto');
  // The chat store names the kind in `title`; this is the fallback when it could not.
  if (prompt?.decision === 'approve_project_always') return t('Liberar sem prazo neste projeto');
  if (prompt?.decision === 'approve_folder_always') return t('Permitir sempre nesta pasta');
  if (prompt?.decision === 'delete_account') return t('Excluir minha conta');
  if (prompt?.decision === 'automation_setup') return t('Trabalho automático');
  if (prompt?.decision === 'support_approve') return t('Aprovar chamado');
  const n = prompt?.actionIds?.length ?? 1;
  return n > 1 ? t('Autorizar {{n}} ações', { n }) : t('Autorizar esta ação');
}

/** Approving a pending action always asks for the PIN, even while unlocked (P§5.6, design spec
 * §5.5). Mounted once, globally, by `app/_layout.tsx`; `pinPrompt` opens it. The sheet stays open
 * (and busy) while `resolvePinPrompt` performs the decision: a wrong PIN shows here with the
 * attempts left; success, a lock or `cancelPinPrompt` close it. */
export function PinPromptSheet() {
  // Re-renders on a language change; the module's `t` reads it.
  useTranslation();
  const pinPrompt = useSessionStore((s) => s.pinPrompt);
  const error = useSessionStore((s) => s.error);
  const attemptsLeft = useSessionStore((s) => s.attemptsLeft);
  const busy = useSessionStore((s) => s.busy);
  const biometricsEnabled = useSessionStore((s) => s.biometricsEnabled);
  const resolvePinPrompt = useSessionStore((s) => s.resolvePinPrompt);
  const cancelPinPrompt = useSessionStore((s) => s.cancelPinPrompt);

  const [pin, setPin] = useState('');

  // A fresh prompt (new action id, or none at all — e.g. a cancel with a partial entry) starts
  // from an empty field. A *rejected* PIN keeps the same prompt open (only `error` changes), so
  // `onChange` below clears the field unconditionally on every submission — this effect alone would
  // leave a wrong PIN's six digits stuck on screen.
  useEffect(() => {
    setPin('');
  }, [pinPrompt?.actionId]);

  const onChange = (next: string) => {
    setPin(next);
    if (next.length === PIN_LENGTH) {
      setPin('');
      void resolvePinPrompt(next);
    }
  };

  return (
    <Sheet open={pinPrompt !== null} onClose={cancelPinPrompt} title={titleOf(pinPrompt)}>
      <View className="gap-6">
        {busy ? (
          <View className="items-center gap-3 py-4">
            <ActivityIndicator />
            <AppText variant="muted">{t('Conferindo o PIN…')}</AppText>
          </View>
        ) : (
          <PinInput value={pin} onChange={onChange} length={PIN_LENGTH} error={Boolean(error)} accessibilityLabel={t('PIN')} />
        )}
        {error ? (
          <AppText className="text-app-danger">
            {error}
            {attemptsLeft !== null ? attemptsSuffix(attemptsLeft) : ''}
          </AppText>
        ) : null}
        {biometricsEnabled ? (
          <Button label={t('Usar biometria')} variant="secondary" onPress={() => void resolvePinPrompt('biometrics')} disabled={busy} />
        ) : null}
        <Button label={t('Cancelar')} variant="ghost" onPress={cancelPinPrompt} disabled={busy} />
      </View>
    </Sheet>
  );
}
