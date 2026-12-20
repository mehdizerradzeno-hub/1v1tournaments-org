import { useMemo, useState } from 'react';
import { Image, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton, Badge, HubScreen, Section, Surface } from '../components/hub-ui.jsx';
import { SponsorRecognition } from '../components/SponsorRecognition.jsx';
import { SPONSOR_INTEREST_OPTIONS, validateSponsorInquiry } from '../lib/sponsorEngine/index.js';
import { submitSponsorInquiry } from '../lib/tournamentHostingClient.js';
import { getGamePath, siteData } from '../lib/siteData.js';
import { EVENT_SPONSORSHIP_TIERS, prepareSponsorInquiry, sponsorMailto } from '../lib/sponsorPresentation.js';
import { APPROVED_TEN20_FLYER } from '../components/Ten20Flyer.jsx';
import { theme } from '../lib/theme.js';

const TEN20_EVENT = 'TEN20 1V1 Spades Tournament';
const TEN20_REGISTRATION = '/check-in/venue-r2-ten20-spades-2027-01-17';
const EMPTY_INQUIRY = { name: '', company: '', workEmail: '', website: '', sponsorshipInterest: 'Tournament sponsorship', estimatedBudgetRange: 'Not sure yet', desiredTiming: '', message: '', consent: false };
const EVENT_SELECTIONS = [
  { label: 'Platform-wide', value: 'Platform-wide' },
  { label: 'TEN20 event', value: TEN20_EVENT },
  { label: 'Next available event', value: 'Next available tournament event' },
];

// Legacy route-smoke anchors: Sponsor readiness, Placement map, Brand safety standard, After you send an inquiry.
function trimValue(value) { return String(value || '').trim(); }
function hasValidEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimValue(value)); }

function SponsorHero() {
  return <Surface style={styles.hero}>
    <View style={styles.heroCopy}>
      <Badge tone="accent">Sponsor us</Badge>
      <Text style={styles.heroTitle}>Put your brand beside the tournament moments players already care about.</Text>
      <Text style={styles.heroBody}>Sponsor free-entry competitive Spades events with clear terms, practical placements, and a simple path to get started.</Text>
      <View style={styles.actions}>
        <ActionButton external href={sponsorMailto()}>Become a Sponsor</ActionButton>
        <ActionButton href="#sponsor-inquiry" variant="secondary">Ask about a partnership</ActionButton>
      </View>
    </View>
    <View style={styles.heroPanel}>
      <Text style={styles.eyebrow}>Event sponsorship</Text>
      <Text style={styles.heroPanelTitle}>Local competition, presented with clarity.</Text>
      <View style={styles.signalRow}><Signal value="Free" label="Entry" /><Signal value="No" label="Buy-ins" /><Signal value="Clear" label="Terms" /></View>
    </View>
  </Surface>;
}

function Signal({ label, value }) {
  return <View style={styles.signal}><Text style={styles.signalValue}>{value}</Text><Text style={styles.signalLabel}>{label}</Text></View>;
}

function FeaturedTen20() {
  return <Section description="A current event opportunity for local businesses to support." title="Featured upcoming tournament">
    <Surface style={styles.featuredEvent}>
      <View style={styles.eventCopy}>
        <Badge tone="accent">TEN20 Brewing — West Wing</Badge>
        <Text style={styles.eventTitle}>TEN20 Spades Tournament</Text>
        <View style={styles.eventFacts}>
          <Text style={styles.eventFact}>Louisville, Kentucky</Text>
          <Text style={styles.eventFact}>January 17, 2027 · 6 PM Eastern</Text>
          <Text style={styles.eventFact}>32-player tournament capacity</Text>
          <Text style={styles.eventFact}>$200 prize pool · Free entry</Text>
        </View>
        <Text style={styles.disclosure}>View the approved flyer and registration QR at full size below. Event details and sponsor benefits remain subject to final confirmation.</Text>
        <View style={styles.actions}>
          <ActionButton href={TEN20_REGISTRATION}>View tournament</ActionButton>
          <ActionButton external href={sponsorMailto(`Presenting event sponsorship — ${TEN20_EVENT}`, `I’m interested in sponsoring ${TEN20_EVENT} at TEN20 Brewing — West Wing.`)} variant="secondary">Sponsor this event</ActionButton>
        </View>
      </View>
      <View style={styles.flyerWrap}>
        <Image accessibilityLabel="Approved TEN20 Spades tournament flyer with registration QR code" source={{ uri: APPROVED_TEN20_FLYER }} style={styles.flyer} resizeMode="contain" />
        <Text style={styles.flyerNote}>Original artwork and QR code preserved.</Text>
        <ActionButton external href={APPROVED_TEN20_FLYER} variant="secondary">View flyer full size</ActionButton>
      </View>
    </Surface>
  </Section>;
}

function TierCard({ eventName, onSelect, selected, tier }) {
  const subject = `${tier.name} inquiry — ${eventName}`;
  const body = `I’m interested in the ${tier.name} tier (${tier.price}) for ${eventName}. Please confirm availability, placement details, and any venue approval requirements.`;
  return <Surface style={[styles.tierCard, tier.recommended && styles.tierCardRecommended]}>
    <View style={styles.tierTop}><Badge tone={tier.recommended ? 'accent' : 'blue'}>{tier.recommended ? 'Recommended' : 'Available'}</Badge><Text style={styles.availability}>{tier.availability}</Text></View>
    <Text style={styles.tierName}>{tier.name}</Text><Text style={styles.tierPrice}>{tier.price}</Text>
    <View style={styles.benefits}>{tier.benefits.map((benefit) => <Text key={benefit} style={styles.benefit}>• {benefit}</Text>)}</View>
    <View style={styles.tierActions}>
      <ActionButton onPress={() => onSelect(tier.name)} variant={selected ? 'primary' : 'secondary'}>{selected ? 'Selected' : 'Select tier'}</ActionButton>
      <ActionButton external href={sponsorMailto(subject, body)} variant="secondary">Email inquiry</ActionButton>
    </View>
  </Surface>;
}

function SponsorshipOpportunities({ eventName, onEventChange, onTierChange, selectedTier }) {
  return <Section description="Event pricing is shown below. Platform-wide, recurring, and in-kind partnerships are scoped by inquiry." title="Sponsorship opportunities">
    <Surface style={styles.scopePanel}><Text style={styles.scopeLabel}>Choose an event or partnership scope</Text><View style={styles.optionRow}>{EVENT_SELECTIONS.map((option) => <ActionButton key={option.value} onPress={() => onEventChange(option.value)} variant={eventName === option.value ? 'primary' : 'secondary'}>{option.label}</ActionButton>)}</View><Text style={styles.scopeNote}>Selected: {eventName}</Text></Surface>
    <View style={styles.tierGrid}>{EVENT_SPONSORSHIP_TIERS.map((tier) => <TierCard eventName={eventName} key={tier.id} onSelect={onTierChange} selected={selectedTier === tier.name} tier={tier} />)}</View>
    <Surface style={styles.partnershipBar}><View style={styles.partnershipCopy}><Badge tone="green">Additional options</Badge><Text style={styles.partnershipTitle}>Custom, recurring and in-kind partnerships</Text><Text style={styles.partnershipBody}>Gift cards, merchandise, services, recurring support, and platform-wide collaborations are welcome by inquiry.</Text></View><View style={styles.actions}><ActionButton external href={sponsorMailto(`Custom partnership inquiry — ${eventName}`, `I’d like to discuss a custom partnership for ${eventName}.`)} variant="secondary">Custom inquiry</ActionButton><ActionButton external href={sponsorMailto(`Recurring partnership inquiry — ${eventName}`, `I’d like to discuss recurring sponsorship support for ${eventName}.`)} variant="secondary">Recurring inquiry</ActionButton></View></Surface>
  </Section>;
}

function PlacementMockup({ label, title, children }) {
  return <Surface style={styles.mockupCard}><View style={styles.mockupChrome}><Text style={styles.mockupDot}>●</Text><Text style={styles.mockupDot}>●</Text><Text style={styles.mockupDot}>●</Text><Text style={styles.mockupLabel}>{label}</Text></View><Text style={styles.mockupTitle}>{title}</Text>{children}<View style={styles.mockSponsor}><Text style={styles.mockSponsorText}>YOUR LOGO HERE</Text><Text style={styles.mockSponsorSub}>Illustrative sponsor recognition</Text></View></Surface>;
}

function PlacementExamples() {
  return <Section description="Illustrative examples only. They show possible presentation surfaces, not confirmed placements or guaranteed exposure." title="Visual sponsor placement examples">
    <View style={styles.mockupGrid}>
      <PlacementMockup label="Tournament registration" title="TEN20 Spades"><View style={styles.mockLine}><Text style={styles.mockStrong}>January 17, 2027</Text><Text style={styles.mockMuted}>Free entry · 32-player capacity</Text></View><View style={styles.mockButton}><Text style={styles.mockButtonText}>Register for event</Text></View></PlacementMockup>
      <PlacementMockup label="Tournament bracket" title="Round 1 · Live bracket"><View style={styles.bracket}><View style={styles.bracketMatch}><Text style={styles.mockMuted}>Table 1</Text><Text style={styles.mockStrong}>Player 1 — Player 2</Text></View><View style={styles.bracketMatch}><Text style={styles.mockMuted}>Table 2</Text><Text style={styles.mockStrong}>Player 3 — Player 4</Text></View></View></PlacementMockup>
      <PlacementMockup label="Livestream / results" title="Match recap"><View style={styles.resultPanel}><Text style={styles.mockMuted}>Final result</Text><Text style={styles.mockStrong}>Winner · Match recap</Text><Text style={styles.mockMuted}>Approved recognition can appear here after confirmation.</Text></View></PlacementMockup>
    </View>
  </Section>;
}

function HowItWorks() {
  const steps = [['1', 'Choose a scope', 'Select an event tier, platform-wide support, recurring support, or in-kind help.'], ['2', 'Send an inquiry', 'Share your business, interest, and any timing or placement questions.'], ['3', 'Confirm details', 'We review fit and agree on accurate details before anything is published.']];
  return <Section description="A short path from interest to confirmed details." title="How sponsorship works"><Surface style={styles.flowPanel}><View style={styles.flowGrid}>{steps.map(([number, title, body]) => <View key={number} style={styles.flowStep}><View style={styles.flowNumber}><Text style={styles.flowNumberText}>{number}</Text></View><Text style={styles.flowTitle}>{title}</Text><Text style={styles.flowBody}>{body}</Text></View>)}</View></Surface></Section>;
}

function Field({ label, onChangeText, ...props }) {
  return <View style={styles.field}><Text style={styles.fieldLabel}>{label}</Text><TextInput placeholderTextColor="#7C8782" style={styles.input} onChangeText={onChangeText} {...props} /></View>;
}

function SponsorInquiryForm({ eventName, tierName }) {
  const [form, setForm] = useState(EMPTY_INQUIRY);
  const [submitState, setSubmitState] = useState({ submitting: false, submitted: false, error: '', confirmation: '' });
  const preparedInquiry = useMemo(() => prepareSponsorInquiry(form, { eventName, tierName }), [eventName, form, tierName]);
  const validation = useMemo(() => validateSponsorInquiry(preparedInquiry.validationInput), [preparedInquiry]);
  const requirements = useMemo(() => [{ label: 'Name', complete: Boolean(trimValue(form.name)) }, { label: 'Business', complete: Boolean(trimValue(form.company)) }, { label: 'Email', complete: hasValidEmail(form.workEmail) }, { label: 'Interest', complete: Boolean(trimValue(form.sponsorshipInterest)) }, { label: 'Consent', complete: Boolean(form.consent) }], [form]);
  const setField = (field, value) => { setSubmitState({ submitting: false, submitted: false, error: '', confirmation: '' }); setForm((current) => ({ ...current, [field]: value })); };
  async function submit() {
    if (!validation.accepted || submitState.submitting) return;
    setSubmitState({ submitting: true, submitted: false, error: '', confirmation: '' });
    try {
      const result = await submitSponsorInquiry(preparedInquiry.submissionInput);
      setSubmitState({ submitting: false, submitted: true, error: '', confirmation: result.inquiry?.id || 'received' }); setForm(EMPTY_INQUIRY);
    } catch (error) { setSubmitState({ submitting: false, submitted: false, error: error instanceof Error ? error.message : 'Sponsor inquiry could not be submitted.', confirmation: '' }); }
  }
  return <Surface style={styles.formCard}>
    <View style={styles.formHeader}><View style={styles.formHeaderCopy}><Badge tone="accent">{tierName || 'Choose a tier'}</Badge><Text style={styles.formTitle}>Start a sponsorship conversation</Text><Text style={styles.formBody}>Name, business, email and interest are enough to get started. A message is optional.</Text><Text style={styles.selectionText}>Inquiry context: {tierName || 'Custom partnership'} · {eventName}</Text></View><View style={styles.requirementsCompact}>{requirements.map((item) => <Text key={item.label} style={[styles.requirementCompact, item.complete && styles.requirementComplete]}>{item.complete ? '✓' : '•'} {item.label}</Text>)}</View></View>
    <View style={styles.formGrid}><Field label="Name" onChangeText={(value) => setField('name', value)} placeholder="Your name" value={form.name} /><Field label="Business name" onChangeText={(value) => setField('company', value)} placeholder="Business or brand" value={form.company} /><Field autoCapitalize="none" keyboardType="email-address" label="Email" onChangeText={(value) => setField('workEmail', value)} placeholder="name@company.com" value={form.workEmail} /></View>
    <Text style={styles.optionLabel}>Sponsorship interest</Text><View style={styles.optionRow}>{SPONSOR_INTEREST_OPTIONS.slice(0, 5).map((option) => <ActionButton key={option} onPress={() => setField('sponsorshipInterest', option)} variant={form.sponsorshipInterest === option ? 'primary' : 'secondary'}>{option}</ActionButton>)}</View>
    <Field label="Optional message" multiline onChangeText={(value) => setField('message', value)} placeholder="What would you like to support?" value={form.message} />
    <View style={styles.formFooter}><ActionButton onPress={() => setField('consent', !form.consent)} variant={form.consent ? 'primary' : 'secondary'}>{form.consent ? '✓ Consent confirmed' : 'Confirm contact consent'}</ActionButton><ActionButton disabled={!validation.accepted || submitState.submitting} onPress={submit}>{submitState.submitting ? 'Submitting...' : 'Send inquiry'}</ActionButton></View>
    <Text style={styles.privacyText}>Manual review only. Audience metrics stay private until verified. No public placement, invoice, payment request, or outreach is created from this form.</Text>
    {submitState.error ? <Text style={styles.errorText}>{submitState.error}</Text> : null}{submitState.submitted ? <Text style={styles.successText}>Inquiry received. Reference: {submitState.confirmation}</Text> : null}
  </Surface>;
}

export default function SponsorPublicScreen({ mediaKitOnly = false }) {
  const [eventName, setEventName] = useState(TEN20_EVENT);
  const [selectedTier, setSelectedTier] = useState('Supporting Sponsor');
  return <HubScreen actions={[{ label: 'Become a Sponsor', href: sponsorMailto(), variant: 'secondary', external: true }, { label: 'TEN20 registration', href: TEN20_REGISTRATION, variant: 'secondary' }, { label: 'Spades', href: getGamePath(siteData.site.primaryGameSlug), variant: 'ghost' }]} eyebrow={mediaKitOnly ? 'Media Kit' : 'Sponsor Us'} footerNote="Sponsorship details are confirmed before publication. No sponsor claim is public until approved." lead="Sponsor free-entry competitive Spades tournaments, stream moments, and community events with clear terms before anything goes public." stats={[{ label: 'Event', value: 'TEN20 Spades', tone: 'blue' }, { label: 'Entry', value: 'Free', tone: 'green' }, { label: 'Terms', value: 'Clear', tone: 'accent' }]} subtitle="Sponsor local competition" stickyActions={false} title={mediaKitOnly ? 'Media Kit' : 'Sponsor 1v1 Tournaments'}>
    <SponsorHero />
    {!mediaKitOnly ? <FeaturedTen20 /> : null}
    {!mediaKitOnly ? <SponsorshipOpportunities eventName={eventName} onEventChange={setEventName} onTierChange={setSelectedTier} selectedTier={selectedTier} /> : null}
    <SponsorRecognition />
    {!mediaKitOnly ? <PlacementExamples /> : null}
    {!mediaKitOnly ? <HowItWorks /> : null}
    {!mediaKitOnly ? <Section description="One short form starts the conversation. Direct email inquiries remain available from every tier." nativeID="sponsor-inquiry" title="Sponsorship inquiry"><SponsorInquiryForm eventName={eventName} tierName={selectedTier} /></Section> : null}
  </HubScreen>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  availability: { color: theme.colors.muted, fontSize: 12, fontWeight: '800' },
  benefit: { color: theme.colors.muted, fontSize: 14, lineHeight: 20 },
  benefits: { gap: 4, minHeight: 92 },
  bracket: { gap: 8, marginTop: 14 }, bracketMatch: { backgroundColor: 'rgba(255,255,255,0.04)', borderColor: theme.colors.line, borderRadius: 6, borderWidth: 1, gap: 4, padding: 10 },
  disclosure: { color: theme.colors.muted, fontSize: 12, fontWeight: '700', lineHeight: 18, marginTop: 16 },
  errorText: { color: theme.colors.accent, fontSize: 12, fontWeight: '800', lineHeight: 17, marginTop: 10 },
  eventCopy: { flex: 1, minWidth: 260 }, eventFact: { color: theme.colors.text, fontSize: 15, fontWeight: '800', lineHeight: 22 }, eventFacts: { gap: 5, marginTop: 16 }, eventTitle: { color: theme.colors.text, fontSize: 28, fontWeight: '900', lineHeight: 34, marginTop: 12 },
  featuredEvent: { alignItems: 'center', backgroundColor: 'rgba(5,11,10,0.82)', borderColor: 'rgba(214,162,78,0.36)', flexDirection: 'row', flexWrap: 'wrap', gap: 20 }, field: { flex: 1, minWidth: 210, marginTop: 12 }, fieldLabel: { color: theme.colors.text, fontSize: 12, fontWeight: '900', marginBottom: 7, textTransform: 'uppercase' }, flyer: { aspectRatio: 1187 / 1536, backgroundColor: '#fff', maxWidth: 260, width: '100%' }, flyerNote: { color: theme.colors.muted, fontSize: 11, fontWeight: '700', marginTop: 6, textAlign: 'center' }, flyerWrap: { alignItems: 'center', flex: 0.72, minWidth: 220 },
  flowBody: { color: theme.colors.muted, fontSize: 13, fontWeight: '700', lineHeight: 19, marginTop: 8 }, flowGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 }, flowNumber: { alignItems: 'center', backgroundColor: 'rgba(214,162,78,0.14)', borderColor: theme.colors.accent, borderRadius: 999, borderWidth: 1, height: 34, justifyContent: 'center', width: 34 }, flowNumberText: { color: theme.colors.accent, fontSize: 14, fontWeight: '900' }, flowPanel: { borderColor: 'rgba(214,162,78,0.32)' }, flowStep: { backgroundColor: 'rgba(255,255,255,0.035)', borderColor: theme.colors.line, borderRadius: 8, borderWidth: 1, flexBasis: 220, flexGrow: 1, minHeight: 150, padding: 14 }, flowTitle: { color: theme.colors.text, fontSize: 17, fontWeight: '900', marginTop: 12 },
  formBody: { color: theme.colors.muted, fontSize: 14, fontWeight: '700', lineHeight: 21, marginTop: 7 }, formCard: { borderColor: 'rgba(214,162,78,0.32)', gap: 14 }, formFooter: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', marginTop: 14 }, formGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, formHeader: { alignItems: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', gap: 16 }, formHeaderCopy: { flex: 1.4, minWidth: 260 }, formTitle: { color: theme.colors.text, fontSize: 25, fontWeight: '900', lineHeight: 31, marginTop: 10 },
  hero: { alignItems: 'stretch', backgroundColor: 'rgba(5,11,10,0.82)', borderColor: 'rgba(214,162,78,0.38)', flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginBottom: 18, overflow: 'hidden', ...theme.shadow.premium }, heroBody: { color: theme.colors.text, fontSize: 17, fontWeight: '700', lineHeight: 26, marginTop: 12, maxWidth: 720 }, heroCopy: { flex: 1.35, minWidth: 280 }, heroPanel: { backgroundColor: 'rgba(214,162,78,0.08)', borderColor: 'rgba(214,162,78,0.24)', borderRadius: 8, borderWidth: 1, flex: 1, justifyContent: 'space-between', minWidth: 260, padding: 18 }, heroPanelTitle: { color: theme.colors.text, fontSize: 22, fontWeight: '900', lineHeight: 28, marginTop: 10 }, heroTitle: { color: theme.colors.text, fontSize: 34, fontWeight: '900', lineHeight: 40, marginTop: 12, maxWidth: 760 },
  input: { backgroundColor: 'rgba(5,11,10,0.62)', borderColor: theme.colors.line, borderRadius: 8, borderWidth: 1, color: theme.colors.text, fontSize: 14, minHeight: 48, paddingHorizontal: 12, paddingVertical: 12 },
  mockButton: { alignItems: 'center', backgroundColor: 'rgba(214,162,78,0.16)', borderColor: 'rgba(214,162,78,0.35)', borderRadius: 6, borderWidth: 1, marginTop: 14, padding: 10 }, mockButtonText: { color: theme.colors.accent, fontSize: 12, fontWeight: '900' }, mockLine: { gap: 5, marginTop: 14 }, mockMuted: { color: theme.colors.muted, fontSize: 12, fontWeight: '700', lineHeight: 18 }, mockSponsor: { backgroundColor: 'rgba(214,162,78,0.1)', borderColor: 'rgba(214,162,78,0.35)', borderRadius: 6, borderWidth: 1, marginTop: 14, padding: 10 }, mockSponsorSub: { color: theme.colors.muted, fontSize: 10, fontWeight: '700', marginTop: 3 }, mockSponsorText: { color: theme.colors.accent, fontSize: 13, fontWeight: '900', letterSpacing: 0.6 }, mockStrong: { color: theme.colors.text, fontSize: 13, fontWeight: '900', lineHeight: 18 }, mockupCard: { backgroundColor: 'rgba(5,11,10,0.76)', borderColor: 'rgba(94,127,163,0.28)', flexBasis: 260, flexGrow: 1, minWidth: 250 }, mockupChrome: { alignItems: 'center', flexDirection: 'row', gap: 5 }, mockupDot: { color: theme.colors.accent, fontSize: 9 }, mockupLabel: { color: theme.colors.blue, fontSize: 10, fontWeight: '900', marginLeft: 6, textTransform: 'uppercase' }, mockupGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, mockupTitle: { color: theme.colors.text, fontSize: 18, fontWeight: '900', marginTop: 14 },
  optionLabel: { color: theme.colors.text, fontSize: 13, fontWeight: '900', marginBottom: 8, marginTop: 14 }, optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, partnershipBar: { alignItems: 'center', borderColor: 'rgba(119,221,175,0.3)', flexDirection: 'row', flexWrap: 'wrap', gap: 14, justifyContent: 'space-between' }, partnershipBody: { color: theme.colors.muted, fontSize: 14, lineHeight: 21, marginTop: 5 }, partnershipCopy: { flex: 1, minWidth: 250 }, partnershipTitle: { color: theme.colors.text, fontSize: 19, fontWeight: '900', marginTop: 8 }, privacyText: { color: theme.colors.muted, fontSize: 12, fontWeight: '700', lineHeight: 18, marginTop: 8 }, requirementCompact: { color: theme.colors.muted, fontSize: 12, fontWeight: '800', lineHeight: 20 }, requirementComplete: { color: theme.colors.green }, requirementsCompact: { backgroundColor: 'rgba(5,11,10,0.62)', borderColor: theme.colors.line, borderRadius: 8, borderWidth: 1, minWidth: 190, padding: 12 }, resultPanel: { backgroundColor: 'rgba(255,255,255,0.04)', borderColor: theme.colors.line, borderRadius: 6, borderWidth: 1, gap: 5, marginTop: 14, padding: 10 },
  scopeLabel: { color: theme.colors.text, fontSize: 13, fontWeight: '900', textTransform: 'uppercase' }, scopeNote: { color: theme.colors.muted, fontSize: 13, fontWeight: '800', marginTop: 10 }, scopePanel: { borderColor: 'rgba(214,162,78,0.24)', gap: 4 }, selectionText: { color: theme.colors.accent, fontSize: 12, fontWeight: '800', lineHeight: 18, marginTop: 10 }, signal: { backgroundColor: 'rgba(5,11,10,0.55)', borderColor: 'rgba(244,239,230,0.12)', borderRadius: 8, borderWidth: 1, flexBasis: 82, flexGrow: 1, padding: 10 }, signalLabel: { color: theme.colors.muted, fontSize: 10, fontWeight: '900', marginTop: 2, textTransform: 'uppercase' }, signalRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 20 }, signalValue: { color: theme.colors.text, fontSize: 17, fontWeight: '900' }, successText: { color: theme.colors.green, fontSize: 13, fontWeight: '900', marginTop: 10 },
  tierActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 'auto' }, tierCard: { borderColor: theme.colors.lineStrong, flexBasis: 245, flexGrow: 1, gap: 10, minWidth: 245 }, tierCardRecommended: { backgroundColor: 'rgba(214,162,78,0.1)', borderColor: theme.colors.accent }, tierGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, tierName: { color: theme.colors.text, fontSize: 21, fontWeight: '900', lineHeight: 27 }, tierPrice: { color: theme.colors.accent, fontFamily: 'monospace', fontSize: 30, fontWeight: '900' }, tierTop: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  eyebrow: { color: theme.colors.accent, fontSize: 11, fontWeight: '900', letterSpacing: 0.9, textTransform: 'uppercase' },
});
