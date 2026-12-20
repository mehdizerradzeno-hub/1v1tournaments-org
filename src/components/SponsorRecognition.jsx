import { Image, Text, View } from 'react-native';

import { ActionButton, Badge, Section, Surface } from './hub-ui.jsx';
import { getConfirmedSponsors } from '../lib/sponsorPresentation.js';

export function SponsorRecognition({ eventSlug, gameSlug, compact = false }) {
  const sponsors = getConfirmedSponsors({ eventSlug, gameSlug });

  if (!sponsors.length) return null;

  return (
    <Section
      description={sponsors.length
        ? 'Confirmed partners supporting this event and the 1v1 Tournaments platform.'
        : 'Confirmed sponsor partners will appear here after host approval.'}
      title={compact ? 'Event sponsors' : 'Confirmed sponsors'}>
      <Surface style={styles.panel}>
        <View style={styles.grid}>
          {sponsors.map((sponsor) => (
              <ActionButton
                accessibilityLabel={`Visit ${sponsor.name}`}
                external
                href={sponsor.website}
                key={sponsor.id}
                style={styles.card}
                variant="secondary">
                {sponsor.logoUrl ? <Image accessibilityLabel={sponsor.logoAlt} source={{ uri: sponsor.logoUrl }} style={styles.logo} /> : null}
                <View style={styles.copy}>
                  <Badge tone="accent">{sponsor.tier}</Badge>
                  <Text style={styles.name}>{sponsor.name}</Text>
                  <Text style={styles.link}>Visit website</Text>
                </View>
              </ActionButton>
          ))}
        </View>
      </Surface>
    </Section>
  );
}

const styles = {
  panel: { borderColor: 'rgba(214, 162, 78, 0.28)' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  card: { flex: 1, minWidth: 220 },
  logo: { width: 54, height: 54, resizeMode: 'contain', marginRight: 12 },
  copy: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  name: { color: '#fff9f0', fontSize: 17, fontWeight: '800', marginTop: 7 },
  link: { color: '#D6A24E', fontSize: 13, marginTop: 5 },
  empty: { gap: 8 },
  emptyTitle: { color: '#fff9f0', fontSize: 18, fontWeight: '800' },
  emptyBody: { color: '#bdb7ad', fontSize: 14, lineHeight: 21, marginBottom: 4 },
};
