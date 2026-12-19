import { rosterStore, storageFailure } from './_roster-storage.mjs';
import { withRegistrationGuard } from './_registration-guard.mjs';
import { retireRegistrationAccount, finishRegistrationRetirement } from './_registration-retirement.mjs';
import { randomUUID } from 'node:crypto';

import {
  euchreDeletionConfig,
  syncEuchreAccountDeletion,
} from './_euchre-account-deletion.mjs';

import {
  accountCanonicalId,
  cleanEmail,
  cleanText,
  getStoreWithFallback,
} from './_account-utils.mjs';
import {
  deleteAccountAliases,
  listAccountAliases,
} from './_shared-account-utils.mjs';
import { deleteOptionalAnalyticsPreference } from './_optional-analytics-preferences.mjs';

const DELETED_PLAYER_NAME = 'Deleted Player';

const DEFAULT_SPADES_DELETION_SYNC_URL =
  'https://1v1spades.com/api/spades/account-deletion-sync';

function spadesDeletionSyncConfig(options = {}) {
  const url = String(
    options.spadesDeletionSyncUrl
    || process.env.SPADES_ACCOUNT_DELETION_SYNC_URL
    || DEFAULT_SPADES_DELETION_SYNC_URL
  ).trim();

  const token = String(
    options.spadesDeletionSyncToken
    || process.env.ACCOUNT_DELETION_SYNC_TOKEN
    || ''
  ).trim();

  return { url, token };
}

export async function syncSpadesAccountDeletion({
  canonicalAccountId,
  legacyV11AccountId = null,
}, options = {}) {
  if (typeof options.syncSpadesDeletion === 'function') {
    return options.syncSpadesDeletion({
      canonicalAccountId,
      legacyV11AccountId,
    });
  }

  const { url, token } = spadesDeletionSyncConfig(options);

  if (!url || token.length < 32) {
    throw new Error(
      'Spades account deletion sync is not configured.',
    );
  }

  const response = await (options.fetchImpl || fetch)(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-account-deletion-token': token,
    },
    body: JSON.stringify({
      canonicalAccountId,
      legacyV11AccountId,
    }),
  });

  const body = await response.json().catch(() => null);

  if (!response.ok || body?.ok !== true) {
    throw new Error(
      `Spades account deletion sync failed with HTTP ${response.status}.`,
    );
  }

  return body;
}

function resolveStore(options, name) {
  return options?.stores?.[name] || getStoreWithFallback(name);
}

function identityMatches(record, identity) {
  if (!record || typeof record !== 'object') return false;

  const ids = [
    record.accountId,
    record.accountCanonicalId,
    record.canonicalAccountId,
  ].map(cleanText).filter(Boolean);

  if (ids.some((value) => identity.ids.has(value))) return true;

  const emails = [
    record.accountEmail,
    record.contactEmail,
    record.email,
  ].map(cleanEmail).filter(Boolean);

  return emails.some((value) => identity.email && value === identity.email);
}

function includesInsensitive(value, needle) {
  if (!needle) return false;
  return String(value || '').toLowerCase().includes(String(needle).toLowerCase());
}

function scrubScalar(key, value, identity, tombstoneId) {
  if (typeof value !== 'string') return value;

  const trimmed = value.trim();

  if (identity.ids.has(trimmed)) {
    return tombstoneId;
  }

  if (
    identity.email
    && (
      cleanEmail(trimmed) === identity.email
      || includesInsensitive(value, identity.email)
    )
  ) {
    if (/email/i.test(key)) return '';
    if (/id$/i.test(key) || key === 'createdBy' || key === 'updatedBy') {
      return tombstoneId;
    }
    return DELETED_PLAYER_NAME;
  }

  const containsName = [...identity.names].some((name) => includesInsensitive(value, name));
  const containsHandle = [...identity.handles].some((handle) => includesInsensitive(value, handle));

  if (containsName || containsHandle) {
    if (/handle/i.test(key)) return '';
    if (/id$/i.test(key)) return tombstoneId;
    return DELETED_PLAYER_NAME;
  }

  return value;
}

function anonymizeIdentityObject(value, identity, tombstoneId) {
  if (Array.isArray(value)) {
    let changed = false;

    const next = value.map((item) => {
      const result = anonymizeIdentityObject(item, identity, tombstoneId);
      changed ||= result.changed;
      return result.value;
    });

    return { changed, value: next };
  }

  if (!value || typeof value !== 'object') {
    return { changed: false, value };
  }

  const matched = identityMatches(value, identity);
  let changed = false;
  const next = {};

  for (const [key, original] of Object.entries(value)) {
    let replacement = original;

    if (typeof original === 'string') {
      replacement = scrubScalar(key, original, identity, tombstoneId);
      changed ||= replacement !== original;
    } else {
      const nested = anonymizeIdentityObject(original, identity, tombstoneId);
      replacement = nested.value;
      changed ||= nested.changed;
    }

    next[key] = replacement;
  }

  if (matched) {
    for (const key of ['accountId', 'accountCanonicalId', 'canonicalAccountId']) {
      if (key in next && cleanText(next[key]) !== tombstoneId) {
        next[key] = tombstoneId;
        changed = true;
      }
    }

    for (const key of ['accountEmail', 'contactEmail', 'email']) {
      if (key in next && next[key] !== '') {
        next[key] = '';
        changed = true;
      }
    }

    for (const key of ['playerHandle', 'handle']) {
      if (key in next && next[key] !== '') {
        next[key] = '';
        changed = true;
      }
    }

    for (const key of ['playerName', 'displayName', 'name']) {
      if (key in next && next[key] !== DELETED_PLAYER_NAME) {
        next[key] = DELETED_PLAYER_NAME;
        changed = true;
      }
    }

    if ('notes' in next && next.notes !== '') {
      next.notes = '';
      changed = true;
    }
  }

  return { changed, value: next };
}

function privacyStore(options, name) {
  return options?.stores?.[name] || rosterStore(name);
}

function guardedPrivacyChange(slug, options, work) {
  return withRegistrationGuard(slug, work, { store: options?.stores?.['tournament-registration-guards'] });
}

// Discovery is only a hint. Registration and withdrawal can complete while
// this list is being read. Never copy a pre-lock snapshot to the new key.
export async function anonymizeTournamentSignups(identity, tombstoneId, options = {}) {
  const store = privacyStore(options, 'tournament-signups');
  const { blobs } = await store.list();
  let changed = 0;
  const matches = row => row?.status === 'redacting'
    ? row.redaction?.owner === tombstoneId : identityMatches(row, identity);

  for (const { key } of blobs) {
    const hint = await store.get(key, { type: 'json' });
    if (!matches(hint)) continue;
    const slug = hint.tournamentSlug || key.split('/')[0];
    await guardedPrivacyChange(slug, options, async commit => {
      const current = await store.getWithMetadata(key, { type: 'json' });
      const row = current?.data;
      if (!matches(row)) return;
      if (!current.etag || (row.tournamentSlug && row.tournamentSlug !== slug)) throw storageFailure();
      // Older event-scoped keys may predate the slug field. Keep their
      // lifecycle evidence. Unscoped records have no event to attach to.
      if (!row.tournamentSlug && !key.includes('/')) {
        await commit(() => store.delete(key));
        changed++;
        return;
      }
      let move = row.redaction;
      if (row.status !== 'redacting') {
        const value = anonymizeIdentityObject(row, identity, tombstoneId).value;
        // These fields identify the entry and its lifecycle, not the player.
        // A username such as "registered" must never change the state.
        for (const field of ['id', 'status', 'tournamentSlug', 'createdAt', 'updatedAt']) {
          if (field in row) value[field] = row[field];
        }
        value.tournamentSlug = slug;
        if (Array.isArray(row.withdrawals)) {
          value.withdrawals = row.withdrawals.map(({ signupId, registeredAt, priorStatus, withdrawnAt }) =>
            ({ signupId, registeredAt, priorStatus, withdrawnAt }));
        }
        move = { owner: tombstoneId, destination: slug + '/deleted-' + randomUUID() + '.json', value };
      }
      // First replace the source with an inactive, anonymous journal. Publishing
      // its replacement cannot duplicate a seat. Any interrupted move is
      // resumable using the same destination after exclusive reconciliation.
      await commit(async () => {
        if (row.status !== 'redacting') {
          const staged = await store.setJSON(key, { tournamentSlug: slug, status: 'redacting', redaction: move },
            { onlyIfMatch: current.etag });
          if (!staged.modified || !staged.etag) throw storageFailure('roster_uncertain');
        }
        const { destination, value } = move;
        const saved = await store.setJSON(destination, value, {
          onlyIfNew: true,
          metadata: { tournamentSlug: slug, status: value.status || 'deleted-account', createdAt: value.createdAt || new Date().toISOString() },
        });
        if (!saved.modified) {
          const previous = await store.get(destination, { type: 'json' });
          if (JSON.stringify(previous) !== JSON.stringify(value)) throw storageFailure('roster_uncertain');
        } else if (!saved.etag) throw storageFailure('roster_uncertain');
        await store.delete(key);
      });
      changed++;
    });
  }
  return changed;
}

async function anonymizeBrackets(identity, tombstoneId, options) {
  const store = privacyStore(options, 'tournament-brackets');
  const { blobs } = await store.list();
  let changed = 0;
  for (const { key } of blobs) {
    const hint = await store.get(key, { type: 'json' });
    if (!hint || !anonymizeIdentityObject(hint, identity, tombstoneId).changed) continue;
    await guardedPrivacyChange(hint.tournamentSlug || key.replace(/\.json$/, ''), options, async commit => {
      for (let i = 0; i < 4; i++) {
        const current = await store.getWithMetadata(key, { type: 'json' });
        if (!current) return;
        if (!current.etag) throw storageFailure();
        const next = anonymizeIdentityObject(current.data, identity, tombstoneId);
        if (!next.changed) return;
        const saved = await commit(() => store.setJSON(key, next.value, { onlyIfMatch: current.etag }));
        if (saved.modified) { changed++; return; }
      }
      throw storageFailure();
    });
  }
  return changed;
}

async function anonymizeStore(storeName, identity, tombstoneId, options) {
  const store = resolveStore(options, storeName);
  const { blobs = [] } = await store.list();
  let changed = 0;

  for (const blob of blobs) {
    const record = await store.get(blob.key, { type: 'json' });
    if (!record) continue;

    const anonymized = anonymizeIdentityObject(
      record,
      identity,
      tombstoneId,
    );

    if (!anonymized.changed) continue;

    await store.setJSON(blob.key, anonymized.value);
    changed += 1;
  }

  return changed;
}

async function deleteMatchingStoreRecords(storeName, identity, options) {
  const store = resolveStore(options, storeName);
  const { blobs = [] } = await store.list();
  let deleted = 0;

  for (const blob of blobs) {
    const record = await store.get(blob.key, { type: 'json' });
    if (!identityMatches(record, identity)) continue;

    await store.delete(blob.key);
    deleted += 1;
  }

  return deleted;
}

async function revokeSharedAuthorizations(identity, options) {
  const store = resolveStore(options, 'shared-account-authorizations');
  const { blobs = [] } = await store.list({ prefix: 'codes/' });
  let deleted = 0;

  for (const blob of blobs) {
    const record = await store.get(blob.key, { type: 'json' });

    if (!identityMatches(record?.identity, identity)) continue;

    const suffix = blob.key.slice('codes/'.length);

    await store.delete(blob.key);
    await store.delete(`claims/${suffix}`).catch(() => {});
    deleted += 1;
  }

  return deleted;
}

export async function deleteCanonicalAccountFootprint(account, options = {}) {
  const canonical = accountCanonicalId(account);
  const accountId = cleanText(account?.id);
  const email = cleanEmail(account?.email);

  // Validate the Euchre integration before starting
  // any irreversible cross-game deletion operations.
  if (typeof options.syncEuchreDeletion !== 'function') {
    euchreDeletionConfig(options);
  }

  const aliasStore = resolveStore(options, 'shared-account-aliases');
  const aliases = await listAccountAliases(canonical, {
    store: aliasStore,
  });

  const legacySpadesAlias =
    aliases.find((alias) => alias.provider === 'spades')
    ?.legacyAccountId || null;

  // Fail closed. The Spades service must finish its privacy cleanup
  // before the canonical Hub identity is removed.
  const spadesCleanup = await syncSpadesAccountDeletion(
    {
      canonicalAccountId: canonical,
      legacyV11AccountId: legacySpadesAlias,
    },
    options,
  );

  // The live Friends authority remains disabled until a transactional central
  // store is approved. Keeping this dependency injectable lets the deletion
  // lifecycle remove every global edge atomically with that future authority
  // without treating independent Blob records as a friend graph.
  // Preserve Hub credentials and aliases until both
  // game services confirm their deletion operations.
  const euchreCleanup = await syncEuchreAccountDeletion(
    { canonicalAccountId: canonical },
    options,
  );

  const friendsCleanup = typeof options.deleteFriendsForAccount === 'function'
    ? await options.deleteFriendsForAccount({ canonicalAccountId: canonical })
    : null;

  // Complete privacy cleanup before invalidating credentials. Repeated calls are safe.
  if (options.redactVenueAccount) await options.redactVenueAccount(canonical);

  const identity = {
    email,
    ids: new Set([canonical, accountId].filter(Boolean)),
    names: new Set([cleanText(account?.playerName)].filter(Boolean)),
    handles: new Set([cleanText(account?.playerHandle)].filter(Boolean)),
  };

  const tombstoneId = await retireRegistrationAccount(account,
    cleanText(options.tombstoneId) || `deleted_${randomUUID()}`, options.stores);
  // Finish the signup pass before discovering brackets. An earlier generation
  // may have committed during that pass and also needs privacy cleanup.
  const signupsAnonymized = await anonymizeTournamentSignups(identity, tombstoneId, options);
  const bracketsAnonymized = await anonymizeBrackets(identity, tombstoneId, options);
  await finishRegistrationRetirement(account, options.stores);

  const [
    aliasesDeleted,
    authorizationsDeleted,
    leaguesAnonymized,
    matchTicketsDeleted,
    optionalAnalyticsPreferenceDeleted,
  ] = await Promise.all([
    deleteAccountAliases(canonical, { store: aliasStore }),
    revokeSharedAuthorizations(identity, options),
    anonymizeStore('leagues', identity, tombstoneId, options),
    deleteMatchingStoreRecords(
      'tournament-match-tickets',
      identity,
      options,
    ),
    deleteOptionalAnalyticsPreference(canonical, {
      store: resolveStore(options, 'player-account-optional-analytics'),
    }),
  ]);

  return {
    aliasesDeleted,
    authorizationsDeleted,
    bracketsAnonymized,
    leaguesAnonymized,
    matchTicketsDeleted,
    optionalAnalyticsPreferenceDeleted,
    signupsAnonymized,
    tombstoneId,
    spadesCleanup,
    euchreCleanup,
    ...(friendsCleanup ? { friendsCleanup } : {}),
  };
}
