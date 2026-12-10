import { proposedReplyText } from '@termhub/mobile-api';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { t, useTranslation } from '@/i18n';

/**
 * What an answer's proposed replies (TER-1309) can do where it is shown: `send` the text as the person's
 * message, a reply to that answer, and which texts already went out that way (`sent`). The fence rule is
 * a static table, so the bubble hands this down through context; without a provider (a tab's
 * conversation, an answer still streaming) the card shows its text with no button.
 */
export type ReplySender = {
  send(text: string): Promise<boolean>;
  sent: ReadonlySet<string>;
};

export const ReplySenderContext = createContext<ReplySender | null>(null);

/**
 * A message the concierge proposes for the person to send as their own (TER-1309), from a ```reply
 * fence: the text shown plain, exactly as it will be sent (like the person's own bubble, never
 * Markdown), in a "Resposta sugerida" card whose "Enviar" sends it. Nothing goes out without the tap;
 * once a message with that text answers the row, the button says "Enviada".
 */
export function ReplyCard({ content }: { content: string }): ReactNode {
  useTranslation();
  const sender = useContext(ReplySenderContext);
  const text = proposedReplyText(content);
  const [sending, setSending] = useState(false);
  const sent = sender?.sent.has(text) ?? false;
  const onSend = async () => {
    if (!sender || sending || sent) return;
    setSending(true);
    try {
      await sender.send(text);
    } finally {
      setSending(false);
    }
  };
  const label = sent ? t('Enviada') : sending ? t('Enviando…') : t('Enviar');
  return (
    <View className="my-1 overflow-hidden rounded-md border border-app-border">
      <View className="min-h-[36px] flex-row items-center justify-between border-b border-app-border bg-app-surface2 pl-3 pr-1">
        <Text className="flex-1 text-xs font-medium text-app-muted" numberOfLines={1}>
          {t('Resposta sugerida')}
        </Text>
        {sender && text ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sent || sending ? label : t('Enviar como minha mensagem')}
            accessibilityState={{ disabled: sent || sending }}
            disabled={sent || sending}
            onPress={() => void onSend()}
            hitSlop={8}
            className={`my-1 min-h-[32px] justify-center rounded px-3 ${sent || sending ? '' : 'bg-app-accent'}`}
          >
            <Text className={`text-xs font-medium ${sent || sending ? 'text-app-muted' : 'text-white'}`}>{label}</Text>
          </Pressable>
        ) : null}
      </View>
      <Text selectable className="px-3 py-2 text-base text-app-text">
        {text}
      </Text>
    </View>
  );
}
