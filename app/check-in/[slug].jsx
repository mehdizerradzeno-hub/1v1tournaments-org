import { useLocalSearchParams } from 'expo-router';
import { Platform } from 'react-native';
import TournamentScreen from '../../src/screens/TournamentScreen.jsx';

import CheckInScreen from '../../src/screens/CheckInScreen.jsx';
import CancelledSummerSeriesScreen from '../../src/screens/CancelledSummerSeriesScreen.jsx';
import { siteData } from '../../src/lib/siteData.js';
import { isCancelledTournamentSlug } from '../../src/lib/tournamentCancellation.js';

export function generateStaticParams() {
  return siteData.tournaments.map((tournament) => ({
    slug: tournament.slug,
  }));
}

function normalizeParam(value) {
  if (Array.isArray(value)) {
    return value[0];
  }

  return value;
}

export default function CheckInRoute() {
  const { mode, slug } = useLocalSearchParams();
  const normalizedMode = normalizeParam(mode);
  const normalizedSlug = normalizeParam(slug);

  if (isCancelledTournamentSlug(normalizedSlug)) {
    return <CancelledSummerSeriesScreen />;
  }

  if (Platform.OS === 'web') {
    return <TournamentScreen key={normalizedSlug} fromCheckIn slug={normalizedSlug} initialAccountMode={normalizedMode} />;
  }

  return (
    <CheckInScreen
      key={`${normalizedSlug || ''}-${normalizedMode || ''}`}
      initialAccountMode={normalizedMode}
      slug={normalizedSlug}
    />
  );
}
