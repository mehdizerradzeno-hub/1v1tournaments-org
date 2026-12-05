import { createHash } from 'node:crypto';

import {
  accountCanonicalId,
  cleanText,
  getStoreWithFallback,
} from './_account-utils.mjs';

export const OPTIONAL_ANALYTICS_POLICY_VERSION = '2026-12-04';
export const OPTIONAL_ANALYTICS_CONSENT_STATES = Object.freeze([
  'undecided',
  'granted',
  'denied',
]);

const STORE_NAME = 'player-account-optional-analytics';

function canonicalId(value) {
  return cleanText(typeof value === 'object' ? accountCanonicalId(value) : value);
}

function preferenceKey(value) {
  return `by-account/${createHash('sha256').update(value).digest('hex')}.json`;
}

function normalizeConsent(value) {
  return OPTIONAL_ANALYTICS_CONSENT_STATES.includes(value) ? value : 'undecided';
}

export function defaultOptionalAnalyticsPreference() {
  return {
    policyVersion: OPTIONAL_ANALYTICS_POLICY_VERSION,
    consent: 'undecided',
    updatedAt: null,
  };
}

export function publicOptionalAnalyticsPreference(preference) {
  const normalized = preference && typeof preference === 'object' ? preference : {};
  return {
    policyVersion: OPTIONAL_ANALYTICS_POLICY_VERSION,
    consent: normalizeConsent(normalized.consent),
    updatedAt: typeof normalized.updatedAt === 'string' ? normalized.updatedAt : null,
  };
}

export async function getOptionalAnalyticsPreference(accountOrId, options = {}) {
  const id = canonicalId(accountOrId);
  if (!id) return defaultOptionalAnalyticsPreference();

  const store = options.store || getStoreWithFallback(STORE_NAME);
  const record = await store.get(preferenceKey(id), { type: 'json' });
  return publicOptionalAnalyticsPreference(record);
}

export async function setOptionalAnalyticsPreference(accountOrId, consent, options = {}) {
  const id = canonicalId(accountOrId);
  const normalizedConsent = normalizeConsent(consent);
  if (!id || !['granted', 'denied'].includes(normalizedConsent)) {
    throw new Error('A canonical account and explicit analytics consent are required.');
  }

  const now = new Date(options.now || Date.now()).toISOString();
  const record = {
    policyVersion: OPTIONAL_ANALYTICS_POLICY_VERSION,
    consent: normalizedConsent,
    updatedAt: now,
  };
  const store = options.store || getStoreWithFallback(STORE_NAME);
  await store.setJSON(preferenceKey(id), record, {
    metadata: {
      policyVersion: OPTIONAL_ANALYTICS_POLICY_VERSION,
      consent: normalizedConsent,
    },
  });
  return record;
}

export async function deleteOptionalAnalyticsPreference(accountOrId, options = {}) {
  const id = canonicalId(accountOrId);
  if (!id) return false;
  const store = options.store || getStoreWithFallback(STORE_NAME);
  await store.delete(preferenceKey(id));
  return true;
}

function syncConfig(environment, game) {
  const prefix = game === 'spades' ? 'SPADES' : 'EUCHRE';
  const defaultUrl = game === 'spades'
    ? 'https://1v1spades.com/api/spades/analytics-opt-out'
    : 'https://1v1euchre.com/api/account/analytics-opt-out';
  return {
    url: String(environment[`${prefix}_ANALYTICS_OPT_OUT_SYNC_URL`] || defaultUrl).trim(),
    token: String(environment.ACCOUNT_ANALYTICS_SYNC_TOKEN || '').trim(),
  };
}

async function syncOne(game, canonicalAccountId, consent, options = {}) {
  const { url, token } = syncConfig(options.environment || process.env, game);
  if (!token || token.length < 32) return { game, status: 'not_configured' };
  const response = await (options.fetchImpl || fetch)(url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(game === 'euchre'
        ? { Authorization: `Bearer ${token}` }
        : { 'x-account-analytics-token': token }),
    },
    body: JSON.stringify({
      action: 'set-optional-analytics',
      canonicalAccountId,
      consent,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.ok !== true) {
    throw new Error(`${game} optional analytics preference was not confirmed.`);
  }
  return { game, status: 'confirmed' };
}

export async function syncOptionalAnalyticsConsent(canonicalAccountId, consent, options = {}) {
  const id = canonicalId(canonicalAccountId);
  if (!id) throw new Error('A canonical account is required for analytics consent.');
  if (!['granted', 'denied'].includes(consent)) throw new Error('Analytics consent is invalid.');
  const results = await Promise.allSettled([
    syncOne('spades', id, consent, options),
    syncOne('euchre', id, consent, options),
  ]);
  return results.map((result, index) => {
    const game = index === 0 ? 'spades' : 'euchre';
    if (result.status === 'fulfilled') return result.value;
    return { game, status: 'pending', error: result.reason?.message || 'sync_failed' };
  });
}

export function syncOptionalAnalyticsWithdrawal(canonicalAccountId, options = {}) {
  return syncOptionalAnalyticsConsent(canonicalAccountId, 'denied', options);
}
