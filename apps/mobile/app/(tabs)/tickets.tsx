import { SupportDashboardScreen } from '@/features/support/view/support-dashboard-screen';

/** The Chamados tab of a portal-only admin or approver (TER-1294); hidden for everyone else. */
export default function TicketsTab() {
  return <SupportDashboardScreen />;
}
