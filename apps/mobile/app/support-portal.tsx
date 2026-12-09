import { SupportPortalScreen } from '@/features/support/view/support-portal-screen';

/** The support portal opened from Ajustes by someone who also has the main app (TER-1281). */
export default function SupportPortalRoute() {
  return <SupportPortalScreen standalone />;
}
