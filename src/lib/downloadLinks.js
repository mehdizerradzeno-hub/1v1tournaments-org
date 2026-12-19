export const APP_STORE_SPADES_URL = 'https://apps.apple.com/us/app/1v1-spades/id6776721716?uo=4';
export const APP_STORE_EUCHRE_URL = 'https://apps.apple.com/us/app/euchre-1v1/id6788707299';
export const WEB_SPADES_URL = 'https://1v1spades.com';
export const WEB_EUCHRE_URL = 'https://1v1euchre.com';
export const WEB_GIN_URL = 'https://onev1-gin-production-sn3e.onrender.com/';
export const TOURNAMENTS_URL = 'https://1v1tournaments.org';

// The build pins a single private rehearsal host. Never trust a request parameter,
// arbitrary Netlify tenant, alias, referrer or the current URL as an invite base.
const rehearsalOrigin = /^https:\/\/ten20-r75-(?:test|restore)-[a-f0-9]{10}\.netlify\.app$/;

export function tournamentOrigin(origin = globalThis.location?.origin,
  rehearsal = process.env.EXPO_PUBLIC_TEN20_ORIGIN) {
  if (!rehearsal) return rehearsalOrigin.test(origin) ? null : TOURNAMENTS_URL;
  if (!rehearsalOrigin.test(rehearsal)
    || (origin && origin !== rehearsal)) return null;
  return rehearsal;
}
export const DISCORD_URL = 'https://discord.gg/WUmaXz7X6';
export const TWITCH_URL = 'https://www.twitch.tv/1v1compspades';
export const YOUTUBE_URL = 'https://m.youtube.com/channel/UCkqnaYQ2I47O8e20sIsHpfQ?ra=m';

export const APP_STORE_BADGE_URL = 'https://developer.apple.com/assets/elements/badges/download-on-the-app-store.svg';

export const downloadLinks = {
  appStoreSpades: APP_STORE_SPADES_URL,
  appStoreEuchre: APP_STORE_EUCHRE_URL,
  webSpades: WEB_SPADES_URL,
  webEuchre: WEB_EUCHRE_URL,
  webGin: WEB_GIN_URL,
  tournaments: TOURNAMENTS_URL,
  discord: DISCORD_URL,
  twitch: TWITCH_URL,
  youtube: YOUTUBE_URL,
};
