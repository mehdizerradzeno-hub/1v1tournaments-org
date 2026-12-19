import { rosterStore } from './_roster-storage.mjs';
import { accountCanonicalId } from './_account-utils.mjs';

// Withdrawals remain at the original key for audit and retry protection.
// No-show, forfeit and bracket eligibility have their own existing rules.
export function activeRegistration(row) {
  return Boolean(row) && row.status !== 'withdrawn' && row.status !== 'redacting';
}

export function registrationStore() {
  return rosterStore('tournament-signups');
}

export function ownsSignup(row, account) {
  if (!account?.id || !row) return false;
  const canonical = accountCanonicalId(account);
  const ids = [row.canonicalAccountId, row.accountCanonicalId].filter(Boolean);
  return (!row.accountId || row.accountId === account.id)
    && ids.every(id => id === canonical) && Boolean(row.accountId || ids.length);
}
