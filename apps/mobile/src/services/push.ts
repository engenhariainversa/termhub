// Push notifications through `expo-notifications` (spec §9). The server sends through the Expo Push
// Service to the token this module reads; the session store registers it (`PUT push-token`) at every
// session start once the permission is granted, and the root layout opens the conversation a tapped push points at.
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { t } from '@/i18n';

/** Android's channel for every push: the Expo Push Service delivers to `default` when a message names
 * none, and the server never names one. */
const ANDROID_CHANNEL = 'default';

/** A push that arrives while the app is open is still shown: the server only skips phones with a live
 * chat socket, so one that lands here is about something the screen may not be showing. */
export function configurePush(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      // Android hides the heads-up banner of a silent notification.
      shouldPlaySound: true,
      // The server's `badge` is the unread count (TER-923).
      shouldSetBadge: true,
    }),
  });
}

/** The OS answer for notifications, in expo's words. */
export type NotificationStatus = 'granted' | 'denied' | 'undetermined';

/** Android's `default` channel: pushes land there, and Android 13+ only shows the permission
 * prompt once a channel exists (a no-op on iOS). */
async function ensureChannel(): Promise<void> {
  await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
    name: t('Notificações'),
    importance: Notifications.AndroidImportance.HIGH,
  });
}

/** The current permission, never prompting. */
export async function notificationStatus(): Promise<NotificationStatus> {
  return (await Notifications.getPermissionsAsync()).status as NotificationStatus;
}

/** The OS prompt (once per install on iOS): only the permissions store calls it, from the primer
 * or Ajustes (permission prompts spec §2). */
export async function requestNotifications(): Promise<NotificationStatus> {
  await ensureChannel();
  return (await Notifications.requestPermissionsAsync()).status as NotificationStatus;
}

/**
 * This phone's Expo push token; `null` on a simulator (no token there), until the permission is
 * granted, or when the build has no EAS project id. It never prompts: the primer does.
 */
export async function expoPushToken(): Promise<string | null> {
  if (!Device.isDevice) return null;
  await ensureChannel();
  if ((await notificationStatus()) !== 'granted') return null;
  const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;
  if (typeof projectId !== 'string') return null;
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

/** A non-empty string field of a push's `data`, or `null`. */
function dataString(data: unknown, key: string): string | null {
  if (!data || typeof data !== 'object') return null;
  const value = (data as Record<string, unknown>)[key];
  return typeof value === 'string' && value ? value : null;
}

/** The conversation a push points at (`data.conversation_id` of `confirmation`, `tab_question` and
 * `reply`), or `null` — a `device_request` names none. */
export const pushConversationId = (data: unknown): string | null => dataString(data, 'conversation_id');

/** The tab an "aba terminou" push names (`data.tab_id`, TER-925), or `null`. */
export const pushTabId = (data: unknown): string | null => dataString(data, 'tab_id');

/** The AI account an "o login expirou" push names (`data.kind: 'ai_login'`, TER-1047), or `null`. */
export const pushAiLoginAccountId = (data: unknown): string | null => (dataString(data, 'kind') === 'ai_login' ? dataString(data, 'account_id') : null);

/** The tickets dashboard a "chamado aguardando aprovação" push opens (`data.kind: 'support_approval'`, TER-1306):
 * its organization, with the ticket it names on top; `null` for any other push. */
export function pushSupportRoute(data: unknown): string | null {
  if (dataString(data, 'kind') !== 'support_approval') return null;
  const org = dataString(data, 'organization_id');
  if (!org) return null;
  const ticket = dataString(data, 'ticket_id');
  return `/support-dashboard?org=${encodeURIComponent(org)}${ticket ? `&ticket=${encodeURIComponent(ticket)}` : ''}`;
}

/** Where a tapped push goes: an expired AI login's "Refazer login" modal, else a ticket awaiting approval's
 * dashboard, else the tab it names (its session screen), else its conversation — at the message it names, if any —
 * else nowhere (the app just opens). */
export function pushRoute(data: unknown): string | null {
  const accountId = pushAiLoginAccountId(data);
  if (accountId) return `/ai-login/${encodeURIComponent(accountId)}`;
  const support = pushSupportRoute(data);
  if (support) return support;
  const tabId = pushTabId(data);
  if (tabId) return `/session/${tabId}`;
  const conversationId = pushConversationId(data);
  if (!conversationId) return null;
  // A notice of the concierge (TER-1101) opens the conversation at its message.
  const messageId = dataString(data, 'message_id');
  return messageId ? `/chat/${conversationId}?message=${encodeURIComponent(messageId)}` : `/chat/${conversationId}`;
}

/** The history row a push was sent for (`data.notification_id`), or `null` for a push from a server
 * older than that field. */
export const pushNotificationId = (data: unknown): string | null => dataString(data, 'notification_id');

/** The app icon's number (TER-923): the history's unread count. Never throws. */
export async function setIconBadge(count: number): Promise<void> {
  await Notifications.setBadgeCountAsync(Math.max(0, count)).catch(() => false);
}

/**
 * Removes from the notification center every delivered push whose history row is `read` (by its
 * `data.notification_id`), or every one when `read` is `'all'` (the session ended). Never throws.
 */
export async function dismissDelivered(read: ReadonlySet<string> | 'all'): Promise<void> {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const id = pushNotificationId(n.request.content.data);
      if (read === 'all' || (id && read.has(id))) await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  } catch {
    // A missing native module or an OS error: the center keeps them, nothing else breaks.
  }
}
