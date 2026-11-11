import { prepareSharedAccountLaunch } from './sharedAccountLaunch.js';

export const EUCHRE_ACCOUNT_ENTRY_ROUTE = '/connect/euchre';
export const EUCHRE_ACCOUNT_DESTINATION = 'https://1v1euchre.com/';
export const EUCHRE_ACCOUNT_STAGING_DESTINATION =
  'https://onev1-euchre-organizer-staging.onrender.com/';

const ALLOWED_EUCHRE_ORIGINS = new Set([
  new URL(EUCHRE_ACCOUNT_DESTINATION).origin,
  new URL(EUCHRE_ACCOUNT_STAGING_DESTINATION).origin,
]);

export function resolveEuchreAccountDestination(value) {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!candidate) return EUCHRE_ACCOUNT_DESTINATION;

  try {
    const url = new URL(String(candidate).trim());
    if (
      url.protocol !== 'https:' ||
      !ALLOWED_EUCHRE_ORIGINS.has(url.origin) ||
      url.username ||
      url.password
    ) {
      return EUCHRE_ACCOUNT_DESTINATION;
    }
    return `${url.origin}/`;
  } catch {
    return EUCHRE_ACCOUNT_DESTINATION;
  }
}
export const EUCHRE_SIGNED_OUT_ACCOUNT_ACTIONS = Object.freeze([
  { id: 'signin', label: 'Sign In' },
  { id: 'create', label: 'Create Account' },
  { id: 'reset', label: 'Forgot / Reset Password' },
]);

export function normalizeEuchreAccountMode(value) {
  const mode = Array.isArray(value) ? value[0] : value;
  return mode === 'create' || mode === 'reset' || mode === 'manage' ? mode : 'signin';
}

export function prepareEuchreAccountReturn(
  fetchImpl = globalThis.fetch,
  destinationUrl = EUCHRE_ACCOUNT_DESTINATION,
) {
  const destination = resolveEuchreAccountDestination(destinationUrl);

  return prepareSharedAccountLaunch({
    audience: 'euchre',
    destinationUrl: destination,
    environment: destination === EUCHRE_ACCOUNT_STAGING_DESTINATION
      ? 'staging'
      : 'production',
    fetchImpl,
    requireAccount: true,
  });
}
