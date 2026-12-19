import { accountCanonicalId, getAccountFromEvent, getStoreWithFallback } from './_account-utils.mjs';
import { emailVerificationForAccount } from './_email-verification.mjs';
import { canManageTournaments, getAdminToken, getBearerToken } from './_host-auth.mjs';
import { loadHostedTournamentRecord } from './_tournament-events-utils.mjs';

// Private is an access boundary. Unlisted/publicDiscovery only control discovery.
// Membership stays in server configuration, never in public event records or invite URLs.
export function isPrivateEvent(record) {
  return String(record?.visibility || '').trim().toLowerCase() === 'private';
}

export function privateMember(slug, principal) {
  if (!principal || !slug) return false;
  try {
    const grants = JSON.parse(process.env.TOURNAMENT_PRIVATE_ACCESS_JSON || '{}');
    return Object.hasOwn(grants, slug) && Array.isArray(grants[slug]) && grants[slug].includes(principal);
  } catch {
    return false;
  }
}

export function accountMayView(record, account) {
  if (!isPrivateEvent(record)) return true;
  return canManageTournaments(account) || (emailVerificationForAccount(account).status === 'verified'
    && privateMember(record.slug, accountCanonicalId(account)));
}

export async function mayViewEvent(request, record, account) {
  if (!isPrivateEvent(record)) return true;
  const token = getAdminToken();
  if (token && getBearerToken(request) === token) return true;
  return accountMayView(record, account === undefined ? await getAccountFromEvent(request) : account);
}

export function currentEvent(slug, storeFor = getStoreWithFallback) {
  return loadHostedTournamentRecord(slug, { store: storeFor('tournament-events', { consistency:'strong' }) });
}

// Only private assignment checks depend on the current bracket for authorization.
// Keep ordinary match tickets on the existing retrying read path.
export async function privateAssignmentBracket(slug) {
  const store = getStoreWithFallback('tournament-brackets', { consistency: 'strong' });
  return store.get(`${slug}.json`, { type: 'json' });
}

export async function mayViewSlug(request, slug, account) {
  return mayViewEvent(request, await currentEvent(slug), account);
}

export const hiddenTournament = () => ({
  statusCode:404,
  headers:{ 'Content-Type':'application/json', 'Cache-Control':'private, no-store' },
  body:JSON.stringify({ error:'That hosted tournament was not found.' }),
});

// Existing, host-assigned live pilot seats authorize only the player's match.
// Never accept an email match or a signup alone as authority for the private assignment.
export function assignedPilotSeat(record, match, account) {
  if (!isPrivateEvent(record) || record.venueRoster || record.gameSlug !== 'euchre'
    || record.status !== 'live' || !account) return false;
  const principal = accountCanonicalId(account);
  return Boolean(match?.players?.some(p => p && (
    (p.accountId && p.accountId === account.id) ||
    (principal && p.canonicalAccountId === principal)
  )));
}
