import { Image, Text, View } from 'react-native';

import { ActionButton, Badge, Surface } from './hub-ui.jsx';

export const APPROVED_TEN20_FLYER = '/ten20/TEN20-Spades-Flyer-With-Contact.png';

export function isTen20Event(event) {
  return /ten20/i.test(`${event?.slug || ''} ${event?.title || ''} ${event?.location || ''}`);
}

export default function Ten20Flyer({ event }) {
  if (!isTen20Event(event)) return null;

  return (
    <Surface style={styles.flyer}>
      <View style={styles.heading}>
        <Badge tone="accent">Approved event flyer</Badge>
        <Text style={styles.title}>TEN20 × 1V1 SPADES</Text>
        <Text style={styles.body}>Original artwork preserved, including the verified registration QR code and event contact details.</Text>
      </View>
      <Image
        accessibilityLabel="Approved TEN20 Spades tournament flyer with registration QR code"
        source={{ uri: APPROVED_TEN20_FLYER }}
        style={styles.image}
        resizeMode="contain"
      />
      <View style={styles.actions}>
        <Text style={styles.note}>The QR artwork is unchanged. Use the event page link if you prefer to register from this device.</Text>
        <ActionButton href={`/check-in/${event.slug}`} variant="secondary">Open TEN20 registration</ActionButton>
      </View>
    </Surface>
  );
}

const styles = {
  flyer: { backgroundColor: '#161719', borderColor: 'rgba(214, 162, 78, 0.55)', gap: 14, alignItems: 'center' },
  heading: { width: '100%', gap: 8 },
  title: { color: '#fff9f0', fontSize: 22, fontWeight: '900', letterSpacing: 0.5 },
  body: { color: '#bdb7ad', fontSize: 14, lineHeight: 20 },
  image: { width: '100%', maxWidth: 560, aspectRatio: 1187 / 1536, backgroundColor: '#fff' },
  actions: { width: '100%', gap: 10 },
  note: { color: '#bdb7ad', fontSize: 13, lineHeight: 19 },
};
