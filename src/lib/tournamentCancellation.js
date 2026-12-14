const CANCELLED_TOURNAMENT_SLUGS = new Set(['spades-summer-series']);

export function isCancelledTournamentSlug(slug) {
  return CANCELLED_TOURNAMENT_SLUGS.has(String(slug || '').trim().toLowerCase());
}
