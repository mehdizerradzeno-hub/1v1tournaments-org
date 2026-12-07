export const ACQUISITION_POLICY_VERSION = '2026-12-06';

export const ACQUISITION_SOURCES = Object.freeze([
  'linkedin',
  'google',
  'reddit',
  'discord',
  'facebook',
  'instagram',
  'youtube',
  'bing',
  'x',
  'email',
  'partner',
  'other_referral',
  'direct_unknown',
  'other_campaign',
]);

const SOURCE_ALIASES = Object.freeze({
  linkedin: 'linkedin',
  google: 'google',
  reddit: 'reddit',
  discord: 'discord',
  facebook: 'facebook',
  instagram: 'instagram',
  youtube: 'youtube',
  bing: 'bing',
  twitter: 'x',
  x: 'x',
  email: 'email',
  newsletter: 'email',
  partner: 'partner',
});

const HOST_SOURCES = [
  ['linkedin.com', 'linkedin'],
  ['google.com', 'google'],
  ['reddit.com', 'reddit'],
  ['discord.com', 'discord'],
  ['discord.gg', 'discord'],
  ['facebook.com', 'facebook'],
  ['instagram.com', 'instagram'],
  ['youtube.com', 'youtube'],
  ['youtu.be', 'youtube'],
  ['bing.com', 'bing'],
  ['twitter.com', 'x'],
  ['x.com', 'x'],
  ['t.co', 'x'],
];

function matchesHost(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

export function classifyAcquisitionSource({
  locationUrl = '',
  referrer = '',
} = {}) {
  let current;

  try {
    current = new URL(locationUrl);
  } catch {
    return 'direct_unknown';
  }

  if (!['https:', 'http:'].includes(current.protocol)) {
    return 'direct_unknown';
  }

  const campaign = current.searchParams
    .get('utm_source')?.trim().toLowerCase();

  if (campaign) {
    return Object.prototype.hasOwnProperty.call(
      SOURCE_ALIASES, campaign
    ) ? SOURCE_ALIASES[campaign] : 'other_campaign';
  }

  try {
    const previous = new URL(referrer);

    if (!['https:', 'http:'].includes(previous.protocol)) {
      return 'direct_unknown';
    }

    const host = previous.hostname.toLowerCase();

    if (
      previous.origin === current.origin ||
      matchesHost(host, '1v1tournaments.org') ||
      matchesHost(host, '1v1spades.com') ||
      matchesHost(host, '1v1euchre.com')
    ) {
      return 'direct_unknown';
    }

    return HOST_SOURCES.find(
      ([domain]) => matchesHost(host, domain)
    )?.[1] || 'other_referral';

  } catch {
    return 'direct_unknown';
  }
}

export function acquisitionCollectionAllowed({
  consent = 'undecided',
  navigatorValue = globalThis.navigator,
  internal = false,
} = {}) {
  return consent === 'granted'
    && internal !== true
    && navigatorValue?.globalPrivacyControl !== true
    && navigatorValue?.doNotTrack !== '1'
    && navigatorValue?.doNotTrack !== 'yes';
}

export function createAcquisitionBrowserId(
  cryptoValue = globalThis.crypto
) {
  if (typeof cryptoValue?.randomUUID !== 'function') {
    return null;
  }

  return cryptoValue.randomUUID();
}

export function isValidAcquisitionBrowserId(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
