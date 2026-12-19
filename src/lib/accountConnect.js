import { tournamentOrigin, TOURNAMENTS_URL } from './downloadLinks.js';
import { prepareSharedAccountLaunch } from './sharedAccountLaunch.js';

export const SHARED_ACCOUNT_ACTIONS = Object.freeze([
  { id: 'signin', label: 'Sign In' },
  { id: 'create', label: 'Create Account' },
  { id: 'reset', label: 'Reset Password' },
]);

const TOURNAMENT_CHECK_IN_PATH = /^\/check-in\/[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/;
export const SPADES_HOSTING_DESTINATION = 'https://1v1spades.com/hosting';

export function resolveTournamentAccountDestination(value) {
  const destination = Array.isArray(value) ? value[0] : value;

  if (typeof destination !== 'string') return '/';

  const normalizedDestination = destination.trim();
  if (tournamentOrigin() === TOURNAMENTS_URL && normalizedDestination === SPADES_HOSTING_DESTINATION) {
    return normalizedDestination;
  }
  return TOURNAMENT_CHECK_IN_PATH.test(normalizedDestination)
    ? normalizedDestination
    : '/';
}

// A verified sign-in immediately leaves the account page for this local route.
// The destination owns its own authorization checks.
export function returningToCheckIn(pathname, returnTo, account) {
  return pathname === '/account' && Boolean(account) && account.emailVerified !== false
    && resolveTournamentAccountDestination(returnTo).startsWith('/check-in/');
}

export async function prepareTournamentAccountReturn(
  returnTo,
  fetchImpl = globalThis.fetch,
) {
  const destination = resolveTournamentAccountDestination(returnTo);

  if (destination === SPADES_HOSTING_DESTINATION) {
    return prepareSharedAccountLaunch({
      audience: 'spades',
      destinationUrl: destination,
      fetchImpl,
      requireAccount: true,
    });
  }

  return { authorized: true, url: destination };
}

export function buildTournamentAccountPath(returnTo = '/', mode = 'signin') {
  const destination = resolveTournamentAccountDestination(returnTo);
  const accountMode = normalizeTournamentAccountMode(mode);
  const search = new URLSearchParams({ mode: accountMode });

  if (destination !== '/') {
    search.set('returnTo', destination);
  }

  return `/account?${search.toString()}`;
}

export function normalizeTournamentAccountMode(value) {
  const mode = Array.isArray(value) ? value[0] : value;
  return mode === 'create' || mode === 'reset' || mode === 'manage' ? mode : 'signin';
}

export function readPasswordRecoveryFragment(hash = globalThis.location?.hash || '') {
  const fragment = String(hash || '').replace(/^#/, '');
  const params = new URLSearchParams(fragment);

  return {
    email: String(params.get('email') || '').trim().toLowerCase().slice(0, 500),
    token: String(params.get('token') || '').trim().slice(0, 512),
  };
}

export function clearPasswordRecoveryFragment(
  history = globalThis.history,
  location = globalThis.location,
) {
  if (!history?.replaceState || !location?.hash) return false;

  const search = new URLSearchParams(location.search || '');
  if (search.get('mode') === 'reset') search.delete('mode');
  const query = search.toString();

  history.replaceState(null, '', `${location.pathname || '/account'}${query ? `?${query}` : ''}`);
  return true;
}

export async function runAccountHandoffOnce(handoffRef, operation) {
  if (handoffRef.current) {
    return { executed: false, value: null };
  }

  handoffRef.current = true;

  try {
    return { executed: true, value: await operation() };
  } catch (error) {
    handoffRef.current = false;
    throw error;
  }
}

export function resolveAccountConnectMode(
  requestedMode,
  {
    hasAccount = false,
    hasRecoveryCredential = false,
    signedOutManageFallback = false,
  } = {},
) {
  if (requestedMode === 'reset' && hasRecoveryCredential) return 'reset';
  if (hasAccount) return 'manage';
  if (requestedMode === 'manage' && signedOutManageFallback) return 'signin';
  return requestedMode;
}

export function shouldShowConnectedAccount(account, mode) {
  return Boolean(account) && mode !== 'reset';
}

export function verifiedAccountReturnCopy(gameName) {
  return `Your 1v1 account is ready to return to ${gameName}.`;
}

export function accountEmailVerificationStatus(account) {
  if (account?.emailVerified === false) return 'required';
  const evidence = account?.emailVerification;
  return evidence?.protocolVersion === '2026-10-30-email-challenge-1'
    && evidence?.status === 'verified'
    && evidence?.method === 'email-code'
    && Number.isFinite(Date.parse(evidence?.verifiedAt || ''))
    ? 'verified' : 'legacy_unknown';
}

export function returnToGameWithoutAccountChange(destination, location = globalThis.location) {
  location?.assign?.(destination);
}

export async function signOutAccountConnectSession(logoutOperation) {
  const result = await logoutOperation();

  if (result?.ok !== true || result.account !== null) {
    throw new Error('Player account could not be signed out.');
  }

  return { account: null, mode: 'signin' };
}

// WebKit can share the new localStorage value without dispatching storage
// to a second visible tab. Compare a marker locally, never poll the account API.
export function watchVenueSignOut(page = globalThis) {
  function marker() {
    try { return page.localStorage?.getItem('hub-event-logout'); }
    catch { return undefined; }
  }
  const initial = marker();
  let refreshing = false;
  function check(event) {
    if (refreshing) return;
    if (event?.persisted || event?.key === 'hub-event-logout' || marker() !== initial) {
      refreshing = true;
      page.location.reload();
    }
  }
  const visible = () => {
    if (page.document.visibilityState !== 'hidden') check();
  };
  const timer = page.setInterval(visible, 2000);
  page.addEventListener('pageshow', check);
  page.addEventListener('storage', check);
  page.document.addEventListener('visibilitychange', visible);
  return () => {
    page.clearInterval(timer);
    page.removeEventListener('pageshow', check);
    page.removeEventListener('storage', check);
    page.document.removeEventListener('visibilitychange', visible);
  };
}
