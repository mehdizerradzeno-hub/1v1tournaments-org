// Public sponsor presentation is deliberately allow-listed. Prospect, inquiry,
// proposal, and draft records must never be rendered by public pages.
export const SPONSOR_STATUSES = Object.freeze({
  confirmed: 'CONFIRMED',
});

// Add a record only after the host has confirmed the partnership and approved
// the public logo, name, link, and placement. Keep this list separate from the
// sponsor CRM stores so public rendering cannot accidentally expose prospects.
export const CONFIRMED_SPONSORS = Object.freeze([]);

export const EVENT_SPONSORSHIP_TIERS = Object.freeze([
  {
    id: 'community',
    name: 'Community Sponsor',
    price: '$50',
    availability: 'Six available positions per event',
    benefits: ['Business logo on sponsor page', 'Direct business website link', 'Event-day recognition'],
  },
  {
    id: 'supporting',
    name: 'Supporting Sponsor',
    price: '$100',
    availability: 'Three available positions per event',
    recommended: true,
    benefits: ['All Community benefits', 'Social media recognition', 'Promotional material placement'],
  },
  {
    id: 'presenting',
    name: 'Presenting Sponsor',
    price: '$250',
    availability: 'One available position per event',
    benefits: ['All Supporting benefits', 'Premium featured placement', 'Dedicated social media recognition', 'Presenting sponsorship naming opportunity, subject to venue approval'],
  },
]);

function clean(value) {
  return String(value || '').trim();
}

function safeWebsite(value) {
  const raw = clean(value);
  if (!raw) return '';

  try {
    const url = new URL(raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

export function getConfirmedSponsors({ eventSlug, gameSlug } = {}) {
  return CONFIRMED_SPONSORS
    .filter((sponsor) => sponsor?.status === SPONSOR_STATUSES.confirmed)
    .filter((sponsor) => {
      const eventSlugs = Array.isArray(sponsor.eventSlugs) ? sponsor.eventSlugs : [];
      const gameSlugs = Array.isArray(sponsor.gameSlugs) ? sponsor.gameSlugs : [];
      const appliesToEvent = !eventSlugs.length || (eventSlug && eventSlugs.includes(eventSlug));
      const appliesToGame = !gameSlugs.length || (gameSlug && gameSlugs.includes(gameSlug));
      return appliesToEvent && appliesToGame;
    })
    .map((sponsor) => ({
      id: clean(sponsor.id || sponsor.name),
      name: clean(sponsor.name),
      website: safeWebsite(sponsor.website),
      logoUrl: safeWebsite(sponsor.logoUrl),
      logoAlt: clean(sponsor.logoAlt || sponsor.name),
      tier: clean(sponsor.tier || 'Partner'),
    }))
    .filter((sponsor) => sponsor.name && sponsor.website);
}

export function sponsorMailto(subject = 'Sponsorship inquiry for 1v1 Tournaments', body = '') {
  const query = [`subject=${encodeURIComponent(subject)}`];
  if (body) query.push(`body=${encodeURIComponent(body)}`);
  return `mailto:mehdi.zerrad@1v1spades.com?${query.join('&')}`;
}

export function prepareSponsorInquiry(form = {}, { eventName = 'the next tournament', tierName = 'Custom inquiry' } = {}) {
  const enteredMessage = clean(form.message);
  const message = enteredMessage || `I’d like to discuss sponsorship opportunities for ${eventName}.`;
  const validationInput = { ...form, message };

  return {
    validationInput,
    submissionInput: {
      ...validationInput,
      message: `[${tierName} · ${eventName}] ${message}`,
      sourcePage: '/sponsors',
    },
  };
}
