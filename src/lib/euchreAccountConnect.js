import { prepareSharedAccountLaunch } from './sharedAccountLaunch.js';

export const EUCHRE_ACCOUNT_ENTRY_ROUTE = '/connect/euchre';
export const EUCHRE_ACCOUNT_DESTINATION = 'https://1v1euchre.com/';
export const EUCHRE_ACCOUNT_TRUSTED_ORIGINS = Object.freeze([
  'https://1v1euchre.com',
  'https://onev1-euchre-production-8p-20261120-prod.onrender.com',
]);
export const EUCHRE_SIGNED_OUT_ACCOUNT_ACTIONS = Object.freeze([
  { id: 'signin', label: 'Sign In' },
  { id: 'create', label: 'Create Account' },
  { id: 'reset', label: 'Forgot / Reset Password' },
]);

export function normalizeEuchreAccountMode(value) {
  const mode = Array.isArray(value) ? value[0] : value;
  return mode === 'create' || mode === 'reset' || mode === 'manage' ? mode : 'signin';
}

export function normalizeEuchreAccountDestination(value) {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (candidate === undefined || candidate === null || String(candidate).trim() === '') {
    return EUCHRE_ACCOUNT_DESTINATION;
  }

  try {
    const url = new URL(String(candidate).trim());
    if (
      url.protocol !== 'https:'
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash
      || !EUCHRE_ACCOUNT_TRUSTED_ORIGINS.includes(url.origin)
    ) {
      return EUCHRE_ACCOUNT_DESTINATION;
    }
    return `${url.origin}/`;
  } catch {
    return EUCHRE_ACCOUNT_DESTINATION;
  }
}

export function prepareEuchreAccountReturn(fetchImpl = globalThis.fetch, destination = EUCHRE_ACCOUNT_DESTINATION) {
  return prepareSharedAccountLaunch({
    audience: 'euchre',
    destinationUrl: normalizeEuchreAccountDestination(destination),
    fetchImpl,
    requireAccount: true,
  });
}
