import {
  classifyAcquisitionSource
} from './acquisitionAnalytics.js';

const ORIGINS = new Set([
  'https://1v1tournaments.org',
  'https://www.1v1tournaments.org'
]);

const ROUTES = Object.freeze({
  '/': 'Home',
  '/about': 'About',
  '/contact': 'Contact',
  '/games': 'Games',
  '/games/spades': 'Spades',
  '/games/euchre': 'Euchre',
  '/games/gin-rummy': 'Gin Rummy',
  '/games/cribbage': 'Cribbage',
  '/spades': 'Spades',
  '/euchre': 'Euchre',
  '/gin': 'Gin Rummy',
  '/tournaments': 'Tournaments',
  '/leagues': 'Leagues',
  '/leagues/euchre': 'Euchre Leagues',
  '/leaderboard': 'Leaderboard',
  '/results': 'Results',
  '/rules': 'Rules',
  '/sponsors': 'Sponsors',
  '/media-kit': 'Media Kit',
  '/live': 'Live',
  '/next': 'Upcoming Events',
  '/stream': 'Stream'
});

const CAMPAIGN_SOURCES = new Set([
  'linkedin',
  'google',
  'reddit',
  'discord',
  'facebook',
  'instagram',
  'youtube',
  'bing',
  'twitter',
  'x',
  'email',
  'newsletter',
  'partner',
  'chatgpt.com'
]);

const CAMPAIGN_MEDIUMS = new Set([
  'social',
  'organic',
  'referral',
  'email',
  'cpc',
  'paid',
  'partner'
]);

const SAFE_REFERRERS = Object.freeze({
  linkedin: 'https://linkedin.com/',
  google: 'https://google.com/',
  reddit: 'https://reddit.com/',
  discord: 'https://discord.com/',
  facebook: 'https://facebook.com/',
  instagram: 'https://instagram.com/',
  youtube: 'https://youtube.com/',
  bing: 'https://bing.com/',
  x: 'https://x.com/'
});

export function googlePageMetadata({
  locationUrl = '',
  referrer = ''
} = {}) {
  try {
    const url = new URL(locationUrl);

    if (
      !ORIGINS.has(url.origin) ||
      url.username ||
      url.password ||
      url.hash
    ) {
      return null;
    }

    const pathname =
      url.pathname.replace(/\/+$/, '') || '/';

    if (
      !Object.prototype.hasOwnProperty.call(
        ROUTES, pathname
      )
    ) {
      return null;
    }

    const seen = new Set();

    for (const [key, value] of url.searchParams) {
      if (seen.has(key)) return null;

      seen.add(key);

      if (
        key === 'utm_source' &&
        CAMPAIGN_SOURCES.has(value)
      ) {
        continue;
      }

      if (
        key === 'utm_medium' &&
        CAMPAIGN_MEDIUMS.has(value)
      ) {
        continue;
      }

      // Unknown parameters may contain credentials,
      // personal identifiers or private invitation data.
      return null;
    }

    const source = classifyAcquisitionSource({
      locationUrl,
      referrer
    });

    const referralSource =
      classifyAcquisitionSource({
        locationUrl: url.origin + pathname,
        referrer
      });

    return Object.freeze({
      route: pathname,
      page_location: url.origin + pathname,
      page_title: ROUTES[pathname],
      page_referrer:
        SAFE_REFERRERS[referralSource] || '',
      acquisition_source: source,

      ...(url.searchParams.has('utm_source')
        ? {
            campaign_source:
              url.searchParams.get('utm_source')
          }
        : {}),

      ...(url.searchParams.has('utm_medium')
        ? {
            campaign_medium:
              url.searchParams.get('utm_medium')
          }
        : {})
    });

  } catch {
    return null;
  }
}
