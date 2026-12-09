import { SupportDashboardScreen } from '@/features/support/view/support-dashboard-screen';

/** The ticket dashboard opened from Ajustes by an approver who also has the main app (TER-1294). */
export default function SupportDashboardRoute() {
  return <SupportDashboardScreen standalone />;
}
