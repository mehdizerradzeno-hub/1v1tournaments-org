import { ActionButton, HubScreen, Section } from '../components/hub-ui.jsx';

export default function CancelledSummerSeriesScreen() {
  return (
    <HubScreen
      actions={[{ label: 'Tournament offerings', href: '/tournaments' }]}
      eyebrow="Event update"
      lead="The Spades Summer Series scheduled for July 18, 2026 was cancelled and did not take place."
      publicShell
      subtitle="Cancelled · July 18, 2026"
      stickyActions={false}
      title="Spades Summer Series">
      <Section description="This page is kept as an accurate event notice." title="Cancellation notice">
        <p style={{ color: '#c9cbd1', fontSize: 16, lineHeight: 25 }}>
          There is no participant list, champion, completed bracket, or result record for this event.
        </p>
        <ActionButton href="/contact" variant="secondary">Contact 1v1 Tournaments</ActionButton>
      </Section>
    </HubScreen>
  );
}
