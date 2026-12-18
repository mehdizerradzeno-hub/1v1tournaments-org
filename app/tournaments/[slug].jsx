import { useLocalSearchParams } from 'expo-router';

import TournamentScreen from '../../src/screens/TournamentScreen.jsx';
import CancelledSummerSeriesScreen from '../../src/screens/CancelledSummerSeriesScreen.jsx';
import { siteData } from '../../src/lib/siteData.js';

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

export default function TournamentRoute() {
  const { slug } = useLocalSearchParams();
  const normalizedSlug = normalizeParam(slug);

  if (normalizedSlug === 'spades-summer-series') {
    return <CancelledSummerSeriesScreen />;
  }

  return <TournamentScreen key={normalizedSlug} slug={normalizedSlug} />;
}
