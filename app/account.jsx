import { useLocalSearchParams } from 'expo-router';

import { Platform, Text } from 'react-native';
import { useHydrated } from '../src/lib/useHydrated.js';
import TournamentAccountScreen from '../src/screens/TournamentAccountScreen.jsx';
import {
  normalizeTournamentAccountMode,
  readPasswordRecoveryFragment,
} from '../src/lib/accountConnect.js';

export default function TournamentAccountRoute() {
  const { mode, returnTo } = useLocalSearchParams();
  // Static HTML has no search params or fragment. Mount the selected form once
  // the browser knows the mode, so profile and recovery links hydrate consistently.
  const hydrated = useHydrated();
  if (Platform.OS === 'web' && !hydrated) {
    return <Text accessibilityLiveRegion="polite">Opening your account…</Text>;
  }
  const recovery = readPasswordRecoveryFragment();

  return (
    <TournamentAccountScreen
      initialEmail={recovery.email}
      initialMode={normalizeTournamentAccountMode(mode)}
      initialRecoveryToken={recovery.token}
      returnTo={returnTo}
    />
  );
}
