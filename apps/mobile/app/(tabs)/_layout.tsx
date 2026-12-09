import { Tabs } from 'expo-router';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { ColorValue } from 'react-native';
import { useApprovesTickets, usePortalOnly } from '@/features/feature-flags/viewmodel/useFeatureFlagsStore';
import { useNotificationsStore } from '@/features/notifications/viewmodel/useNotificationsStore';
import { useTranslation } from '@/i18n';

type IosSymbol = Extract<SymbolViewProps['name'], string>;
type AndroidSymbol = NonNullable<Exclude<SymbolViewProps['name'], string>['android']>;

/** SF Symbols on iOS (the selected tab shows the filled variant), Material Symbols on Android. */
const tabIcon =
  (ios: IosSymbol, iosSelected: IosSymbol, android: AndroidSymbol) =>
  ({ color, size, focused }: { color: ColorValue; size: number; focused: boolean }) => (
    <SymbolView name={{ ios: focused ? iosSelected : ios, android }} tintColor={color} size={size} />
  );

/** Home (TER-541) first, where the app opens, then the four tabs of spec §11.2; Notificações carries
 * the unread count (design spec §7). A collaborator who only has the support portal (TER-1281) gets Suporte
 * and Ajustes instead: the main app's tabs are hidden (`href: null`) and Home sends them to Suporte. */
export default function TabsLayout() {
  const { t } = useTranslation();
  const unread = useNotificationsStore((s) => s.unread);
  const portal = usePortalOnly();
  // TER-1294: a portal-only admin or approver also gets the ticket dashboard as a tab.
  const approves = useApprovesTickets();
  /** A main-app tab, hidden from a portal-only person. */
  const main = portal ? { href: null } : {};
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: { backgroundColor: '#0F1320', borderTopColor: '#1F2433' },
        tabBarActiveTintColor: '#7C87F7',
        tabBarInactiveTintColor: '#9CA3AF',
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('Home'), tabBarIcon: tabIcon('house', 'house.fill', 'home'), ...main }} />
      <Tabs.Screen name="chats" options={{ title: t('Chats'), tabBarIcon: tabIcon('bubble.left.and.bubble.right', 'bubble.left.and.bubble.right.fill', 'forum'), ...main }} />
      <Tabs.Screen
        name="notifications"
        options={{ title: t('Notificações'), tabBarBadge: unread > 0 ? unread : undefined, tabBarIcon: tabIcon('bell', 'bell.fill', 'notifications'), ...main }}
      />
      <Tabs.Screen name="progress" options={{ title: t('Progresso'), tabBarIcon: tabIcon('chart.bar', 'chart.bar.fill', 'bar_chart'), ...main }} />
      <Tabs.Screen name="support" options={{ title: t('Suporte'), tabBarIcon: tabIcon('lifepreserver', 'lifepreserver.fill', 'support'), ...(portal ? {} : { href: null }) }} />
      <Tabs.Screen name="tickets" options={{ title: t('Chamados'), tabBarIcon: tabIcon('tray.full', 'tray.full.fill', 'inbox'), ...(portal && approves ? {} : { href: null }) }} />
      <Tabs.Screen name="settings" options={{ title: t('Ajustes'), tabBarIcon: tabIcon('gearshape', 'gearshape.fill', 'settings') }} />
    </Tabs>
  );
}
