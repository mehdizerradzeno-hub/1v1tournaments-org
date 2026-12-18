import { usePathname } from 'expo-router';
import { Platform } from 'react-native';
import HomeScreen from './HomeScreen';

import NextScreen from './NextScreen';
import '../styles/tournamentResponsive.css';

export default function TournamentLandingRoute() {
  const pathname = usePathname();

  if (Platform.OS === 'web' && pathname.replace(/\/$/, '') === '/tournaments') return <HomeScreen />;

  return <NextScreen showDiscovery={pathname === '/tournaments'} />;
}
