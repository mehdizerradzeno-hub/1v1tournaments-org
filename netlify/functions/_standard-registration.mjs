import { getStoreWithFallback } from './_account-utils.mjs';

// Withdrawals remain at the original key for audit and retry protection.
// No-show, forfeit and bracket eligibility have their own existing rules.
export function activeRegistration(row) {
  return Boolean(row) && row.status !== 'withdrawn';
}

export function registrationStore() {
  return getStoreWithFallback('tournament-signups', { consistency: 'strong' });
}
