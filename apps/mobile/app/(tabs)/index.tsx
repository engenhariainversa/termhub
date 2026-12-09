import { Redirect } from 'expo-router';
import { usePortalOnly } from '@/features/feature-flags/viewmodel/useFeatureFlagsStore';
import { HomeScreen } from '@/features/home/view/home-screen';

/** Home (TER-541); a collaborator who only has the support portal lands on Suporte instead (TER-1281). */
export default function HomeTab() {
  const portal = usePortalOnly();
  if (portal) return <Redirect href="/(tabs)/support" />;
  return <HomeScreen />;
}
