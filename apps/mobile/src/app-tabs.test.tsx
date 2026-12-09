import { render } from '@testing-library/react-native';

/** The screens the bar was given, in order: the real navigator needs a whole app around it. */
const mockScreens: { name: string; title: string; hidden: boolean }[] = [];
let mockPortalOnly = false;
let mockApproves = false;
jest.mock('expo-router', () => {
  const Tabs = ({ children }: { children: unknown }) => children;
  Tabs.Screen = ({ name, options }: { name: string; options: { title: string; href?: null } }) => {
    mockScreens.push({ name, title: options.title, hidden: options.href === null });
    return null;
  };
  return { Tabs };
});
jest.mock('@/features/notifications/viewmodel/useNotificationsStore', () => ({ useNotificationsStore: () => 0 }));
jest.mock('@/features/feature-flags/viewmodel/useFeatureFlagsStore', () => ({ usePortalOnly: () => mockPortalOnly, useApprovesTickets: () => mockApproves }));

beforeEach(() => {
  mockScreens.length = 0;
  mockPortalOnly = false;
  mockApproves = false;
});

import TabsLayout from '../app/(tabs)/_layout';

it('puts Home first, where the app opens, then Chats (TER-541)', async () => {
  await render(<TabsLayout />);
  expect(mockScreens.filter((s) => !s.hidden).map((s) => [s.name, s.title])).toEqual([
    ['index', 'Home'],
    ['chats', 'Chats'],
    ['notifications', 'Notificações'],
    ['progress', 'Progresso'],
    ['settings', 'Ajustes'],
  ]);
});

it('gives a portal-only collaborator Suporte and Ajustes, nothing of the main app (TER-1281)', async () => {
  mockPortalOnly = true;
  await render(<TabsLayout />);
  expect(mockScreens.filter((s) => !s.hidden).map((s) => [s.name, s.title])).toEqual([
    ['support', 'Suporte'],
    ['settings', 'Ajustes'],
  ]);
});

it('adds Chamados for a portal-only admin or approver (TER-1294), never for someone with the main app', async () => {
  mockPortalOnly = true;
  mockApproves = true;
  await render(<TabsLayout />);
  expect(mockScreens.filter((s) => !s.hidden).map((s) => s.name)).toEqual(['support', 'tickets', 'settings']);
  mockScreens.length = 0;
  mockPortalOnly = false;
  await render(<TabsLayout />);
  expect(mockScreens.filter((s) => !s.hidden).map((s) => s.name)).not.toContain('tickets');
});
