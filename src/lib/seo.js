import { getResults } from './siteData.js';

const INDEXABLE_ROUTES = new Set([
  '/', '/about', '/contact', '/games', '/games/spades', '/games/euchre',
  '/tournaments', '/hosting', '/leagues', '/rules', '/sponsors', '/media-kit', '/leaderboard',
]);

export function robotsDirectiveForRoute(pathname, options = {}) {
  const path = String(pathname || '/').replace(/\/+$/, '') || '/';
  const hasResults = options.hasResults ?? getResults().length > 0;
  if (path === '/results') return hasResults ? 'index, follow' : 'noindex, follow';
  if (path === '/tournaments/spades-summer-series') return 'noindex, follow';
  return INDEXABLE_ROUTES.has(path) ? 'index, follow' : 'noindex, follow';
}
