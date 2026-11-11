import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { EMAIL_VERIFICATION_PROTOCOL_VERSION, emailVerificationForAccount } from './_email-verification.mjs';
import { sharedAccountStore } from './_shared-account-store.mjs';

import {
  accountCanonicalId,
  cleanText,
  hasClaimedPlayerUsername,
  isAccountDeleted,
  listAccountsByCanonicalIds,
  playerUsernameForAccount,
} from './_account-utils.mjs';

export const SHARED_IDENTITY_PROTOCOL_VERSION = '2026-08-04';
export const GAME_AUTHORIZATION_TTL_MS = 2 * 60 * 1000;

const ALIAS_STORE_NAME = 'shared-account-aliases';
const AUTHORIZATION_STORE_NAME = 'shared-account-authorizations';

const EUCHRE_STAGING_ENROLLMENT_STORE_NAME =
  'shared-account-euchre-staging-enrollments';

const SUPPORTED_GAMES = new Set(['spades', 'euchre', 'gin']);
const GAME_SECRET_ENVIRONMENT_KEYS = Object.freeze({
  spades: 'SHARED_ACCOUNT_SPADES_SECRET',
  euchre: 'SHARED_ACCOUNT_EUCHRE_SECRET',
  gin: 'SHARED_ACCOUNT_GIN_SECRET',
});

export class SharedAccountContractError extends Error {
  constructor(message, statusCode = 400, code = 'shared_account_error') {
    super(message);
    this.name = 'SharedAccountContractError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function hashKey(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function resolveStore(store, name) {
  return store || sharedAccountStore(name);
}

export function normalizeGameAudience(value) {
  const audience = cleanText(value).toLowerCase();
  return SUPPORTED_GAMES.has(audience) ? audience : '';
}

function normalizeAlias(value = {}) {
  const provider = normalizeGameAudience(value.provider);
  const legacyAccountId = cleanText(value.legacyAccountId);

  if (!provider || !legacyAccountId) {
    throw new SharedAccountContractError(
      'Choose a supported game provider and legacy account ID.',
      400,
      'invalid_alias',
    );
  }

  return { provider, legacyAccountId };
}

function aliasKey(provider, legacyAccountId) {
  return `by-alias/${provider}/${hashKey(`${provider}:${legacyAccountId}`)}.json`;
}

function authorizationKey(code) {
  return `codes/${hashKey(code)}.json`;
}

function authorizationClaimKey(code) {
  return `claims/${hashKey(code)}.json`;
}


function euchreStagingEnrollmentKey(canonicalAccountId) {
  return `accounts/${hashKey(canonicalAccountId)}.json`;
}

export function euchreStagingIdentity(identity) {
  if (
    identity?.protocolVersion !== SHARED_IDENTITY_PROTOCOL_VERSION
    || !cleanText(identity?.canonicalAccountId)
    || identity.emailVerified !== true
    || identity.emailVerification?.protocolVersion !== EMAIL_VERIFICATION_PROTOCOL_VERSION
    || identity.emailVerification?.status !== 'verified'
    || identity.emailVerification?.method !== 'email-code'
    || !Number.isFinite(Date.parse(identity.emailVerification?.verifiedAt))
    || Date.parse(identity.emailVerification.verifiedAt) > Date.now()
  ) {
    throw new SharedAccountContractError(
      'Verify your Hub email before entering Euchre staging.',
      403,
      'staging_verification_required',
    );
  }
  // A staging service does not need production Spades/Gin account linkages.
  return {
    protocolVersion: identity.protocolVersion,
    canonicalAccountId: identity.canonicalAccountId,
    displayName: identity.displayName,
    handle: identity.handle,
    emailVerified: true,
    emailVerification: {
      protocolVersion: identity.emailVerification.protocolVersion,
      status: 'verified',
      method: 'email-code',
      verifiedAt: identity.emailVerification.verifiedAt,
    },
    aliases: [],
  };
}

export async function enrollEuchreStagingAccount(identity, options = {}) {
  const canonicalAccountId = cleanText(identity?.canonicalAccountId);

  if (
    !canonicalAccountId ||
    canonicalAccountId.length > 128 ||
    identity?.protocolVersion !== SHARED_IDENTITY_PROTOCOL_VERSION
  ) {
    throw new SharedAccountContractError(
      'A verified canonical account is required.',
      400,
      'invalid_staging_enrollment',
    );
  }

  euchreStagingIdentity(identity);

  const store = resolveStore(
    options.store,
    EUCHRE_STAGING_ENROLLMENT_STORE_NAME,
  );

  await store.setJSON(
    euchreStagingEnrollmentKey(canonicalAccountId),
    { canonicalAccountId },
  );

  return canonicalAccountId;
}

export async function deleteEuchreStagingEnrollment(canonicalAccountId, options = {}) {
  const canonicalId = cleanText(canonicalAccountId);
  if (!canonicalId) return;
  const store = resolveStore(options.store, EUCHRE_STAGING_ENROLLMENT_STORE_NAME);
  await store.delete(euchreStagingEnrollmentKey(canonicalId));
}

export async function approvedEuchreStagingIdentityKeys(
  identityKeysValue,
  options = {},
) {
  if (!Array.isArray(identityKeysValue)) {
    throw new SharedAccountContractError(
      'Identity keys must be an array.',
      400,
      'invalid_identity_lookup',
    );
  }

  const keys = [...new Set(identityKeysValue.map((value) => {
    const key = typeof value === 'string' ? value.trim() : '';

    if (!key || key.length > 128) {
      throw new SharedAccountContractError(
        'Invalid identity key.',
        400,
        'invalid_identity_lookup',
      );
    }

    return key;
  }))];

  if (keys.length > 100) {
    throw new SharedAccountContractError(
      'At most 100 identities can be resolved.',
      400,
      'identity_lookup_limit',
    );
  }

  if (!keys.length) return [];

  const store = resolveStore(
    options.store,
    EUCHRE_STAGING_ENROLLMENT_STORE_NAME,
  );

  const approved = await Promise.all(keys.map(async (key) => {
    const record = await store.get(
      euchreStagingEnrollmentKey(key),
      { type: 'json' },
    );

    return record?.canonicalAccountId === key ? key : null;
  }));

  return approved.filter(Boolean);
}

export async function lookupCanonicalAccountByAlias(provider, legacyAccountId, options = {}) {
  const alias = normalizeAlias({ provider, legacyAccountId });
  const store = resolveStore(options.store, ALIAS_STORE_NAME);
  const record = await store.get(aliasKey(alias.provider, alias.legacyAccountId), { type: 'json' });
  return cleanText(record?.canonicalAccountId) || null;
}

export async function listAccountAliases(canonicalAccountId, options = {}) {
  const canonicalId = cleanText(canonicalAccountId);
  if (!canonicalId) return [];

  const store = resolveStore(options.store, ALIAS_STORE_NAME);
  const { blobs = [] } = await store.list({ prefix: 'by-alias/' });
  const records = await Promise.all(blobs.map((blob) => store.get(blob.key, { type: 'json' })));

  return records
    .filter((record) => cleanText(record?.canonicalAccountId) === canonicalId)
    .map((record) => ({
      provider: normalizeGameAudience(record.provider),
      legacyAccountId: cleanText(record.legacyAccountId),
    }))
    .filter((record) => record.provider && record.legacyAccountId)
    .sort((left, right) => `${left.provider}:${left.legacyAccountId}`.localeCompare(`${right.provider}:${right.legacyAccountId}`));
}

export async function deleteAccountAliases(canonicalAccountId, options = {}) {
  const canonicalId = cleanText(canonicalAccountId);
  if (!canonicalId) return 0;

  const store = resolveStore(options.store, ALIAS_STORE_NAME);
  const { blobs = [] } = await store.list({ prefix: 'by-alias/' });
  let deleted = 0;

  for (const blob of blobs) {
    const record = await store.get(blob.key, { type: 'json' });
    if (cleanText(record?.canonicalAccountId) !== canonicalId) continue;

    await store.delete(blob.key);
    deleted += 1;
  }

  return deleted;
}

export async function addAccountAlias(account, aliasValue, options = {}) {
  const canonicalAccountId = accountCanonicalId(account);
  if (!canonicalAccountId) {
    throw new SharedAccountContractError('A canonical account is required before linking an alias.', 400, 'canonical_account_required');
  }

  const alias = normalizeAlias(aliasValue);
  const store = resolveStore(options.store, ALIAS_STORE_NAME);
  const key = aliasKey(alias.provider, alias.legacyAccountId);
  const existing = await store.get(key, { type: 'json' });

  if (existing) {
    if (cleanText(existing.canonicalAccountId) !== canonicalAccountId) {
      throw new SharedAccountContractError(
        'That legacy account is already linked to another canonical account.',
        409,
        'alias_collision',
      );
    }

    return { alias, canonicalAccountId, created: false };
  }

  const record = {
    ...alias,
    canonicalAccountId,
    createdAt: new Date(options.now || Date.now()).toISOString(),
  };

  try {
    const result = await store.setJSON(key, record, {
      onlyIfNew: true,
      metadata: {
        provider: alias.provider,
        canonicalAccountId,
      },
    });
    if (result?.modified === false) throw new Error('Alias reservation exists.');
  } catch {
    const racedRecord = await store.get(key, { type: 'json' });
    if (cleanText(racedRecord?.canonicalAccountId) === canonicalAccountId) {
      return { alias, canonicalAccountId, created: false };
    }
    throw new SharedAccountContractError(
      'That legacy account is already linked to another canonical account.',
      409,
      'alias_collision',
    );
  }

  return { alias, canonicalAccountId, created: true };
}

export async function sharedIdentityForAccount(account, options = {}) {
  const canonicalAccountId = accountCanonicalId(account);
  if (!canonicalAccountId) return null;

  const handle = playerUsernameForAccount(account);
  if (!handle || !hasClaimedPlayerUsername(account)) {
    throw new SharedAccountContractError(
      'Choose a unique username in your 1v1 account before entering a game.',
      409,
      'username_required',
    );
  }

  return {
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    canonicalAccountId,
    // `playerName` is a legacy event-schema field.  A shared game identity
    // must never revive that temporary/free-form name after the account has
    // claimed its permanent username.
    displayName: handle,
    handle,
    emailVerified: account.emailVerified !== false,
    emailVerification: emailVerificationForAccount(account),
    aliases: options.skipAliases ? [] : await listAccountAliases(canonicalAccountId, options),
  };
}

export async function resolveGameAccountIdentities(identityKeysValue, audienceValue, options = {}) {
  const audience = normalizeGameAudience(audienceValue);
  if (!audience) {
    throw new SharedAccountContractError(
      'Choose a supported game audience.',
      400,
      'invalid_audience',
    );
  }
  if (!Array.isArray(identityKeysValue)) {
    throw new SharedAccountContractError(
      'Identity keys must be an array.',
      400,
      'invalid_identity_lookup',
    );
  }

  const identityKeys = [...new Set(identityKeysValue.map((value) => {
    const identityKeyValue = typeof value === 'string' ? value.trim() : '';
    if (!identityKeyValue || identityKeyValue.length > 128) {
      throw new SharedAccountContractError(
        'Identity keys must be non-empty strings of at most 128 characters.',
        400,
        'invalid_identity_lookup',
      );
    }
    return identityKeyValue;
  }))];
  if (identityKeys.length > 100) {
    throw new SharedAccountContractError(
      'At most 100 identities can be resolved at once.',
      400,
      'identity_lookup_limit',
    );
  }
  if (!identityKeys.length) return [];

  const aliasPairs = options.canonicalOnly ? [] : await Promise.all(identityKeys.map(async (identityKeyValue) => [
    identityKeyValue,
    await lookupCanonicalAccountByAlias(audience, identityKeyValue, {
      store: options.aliasStore,
    }),
  ]));
  const canonicalByIdentityKey = new Map(aliasPairs);
  const candidateCanonicalIds = new Set(identityKeys);
  for (const canonicalAccountId of canonicalByIdentityKey.values()) {
    if (canonicalAccountId) candidateCanonicalIds.add(canonicalAccountId);
  }

  const accounts = await listAccountsByCanonicalIds(
    [...candidateCanonicalIds],
    { store: options.accountStore },
  );
  const accountByCanonicalId = new Map(
    accounts.map((account) => [accountCanonicalId(account), account]),
  );
  const resolvedCanonicalIds = new Set();
  const identities = [];

  for (const identityKeyValue of identityKeys) {
    const canonicalAccountId = canonicalByIdentityKey.get(identityKeyValue) || identityKeyValue;
    if (resolvedCanonicalIds.has(canonicalAccountId)) continue;
    const account = accountByCanonicalId.get(canonicalAccountId);
    if (!account || (options.canonicalOnly && (account.deletedAt || account.status === 'deleted'))) continue;
    if (options.canonicalOnly && await isAccountDeleted(account.id || canonicalAccountId, {
      store: options.deletionStore,
    })) continue;
    const identity = await sharedIdentityForAccount(account, {
      store: options.aliasStore,
      skipAliases: options.canonicalOnly,
    });
    if (!identity) continue;
    identities.push(identity);
    resolvedCanonicalIds.add(canonicalAccountId);
  }

  return identities;
}

export async function createGameAuthorization(identity, audienceValue, options = {}) {
  const audience = normalizeGameAudience(audienceValue);
  if (!audience) {
    throw new SharedAccountContractError('Choose a configured game for account authorization.', 400, 'invalid_audience');
  }
  if (!identity?.canonicalAccountId || identity.protocolVersion !== SHARED_IDENTITY_PROTOCOL_VERSION) {
    throw new SharedAccountContractError('A current canonical identity is required.', 400, 'invalid_identity');
  }

  if (options.environment != null && options.environment !== 'production'
    && !(audience === 'euchre' && options.environment === 'staging')) {
    throw new SharedAccountContractError('Unsupported game authorization environment.', 400, 'invalid_environment');
  }
  const authorizationIdentity = audience === 'euchre' && options.environment === 'staging'
    ? euchreStagingIdentity(identity)
    : identity;
  const store = resolveStore(options.store, AUTHORIZATION_STORE_NAME);
  const authorizationCode = (options.codeFactory || (() => randomBytes(32).toString('base64url')))();
  const now = Number(options.now ?? Date.now());
  const ttlMs = Math.min(Number(options.ttlMs || GAME_AUTHORIZATION_TTL_MS), GAME_AUTHORIZATION_TTL_MS);
  const record = {
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    audience,
    ...(audience === 'euchre' ? {
      environment: options.environment === 'staging'
        ? 'staging'
        : 'production',
    } : {}),
    identity: authorizationIdentity,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };

  const result = await store.setJSON(authorizationKey(authorizationCode), record, {
    onlyIfNew: true,
    metadata: {
      audience,
      canonicalAccountId: identity.canonicalAccountId,
      expiresAt: record.expiresAt,
    },
  });
  if (result?.modified === false) {
    throw new SharedAccountContractError('Account authorization could not be issued. Try again.', 503, 'authorization_collision');
  }

  return {
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    authorizationCode,
    audience,
    expiresAt: record.expiresAt,
  };
}

export async function exchangeGameAuthorization(authorizationCode, audienceValue, options = {}) {
  const code = cleanText(authorizationCode);
  const audience = normalizeGameAudience(audienceValue);
  if (!code || !audience) {
    throw new SharedAccountContractError('A valid authorization code and audience are required.', 400, 'invalid_authorization');
  }

  const store = resolveStore(options.store, AUTHORIZATION_STORE_NAME);
  const record = await store.get(authorizationKey(code), { type: 'json' });
  if (!record) {
    throw new SharedAccountContractError('That account authorization was not found.', 401, 'authorization_not_found');
  }
  if (record.audience !== audience) {
    throw new SharedAccountContractError('That account authorization belongs to a different game.', 403, 'wrong_audience');
  }
  // Legacy Euchre codes without an environment are production-only.
  // Reject mismatches before creating the one-time consumption record.
  if (audience === 'euchre') {
    const expectedEnvironment = options.environment === 'staging'
      ? 'staging'
      : 'production';
    const actualEnvironment = record.environment ?? 'production';

    if (actualEnvironment !== expectedEnvironment) {
      throw new SharedAccountContractError(
        'That authorization belongs to a different environment.',
        403,
        'wrong_environment',
      );
    }
  }

  if (
    record.protocolVersion !== SHARED_IDENTITY_PROTOCOL_VERSION
    || record.identity?.protocolVersion !== SHARED_IDENTITY_PROTOCOL_VERSION
    || !cleanText(record.identity?.canonicalAccountId)
  ) {
    throw new SharedAccountContractError('That account authorization is invalid.', 401, 'invalid_authorization');
  }
  const expiresAt = Date.parse(record.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Number(options.now ?? Date.now())) {
    throw new SharedAccountContractError('That account authorization expired.', 401, 'authorization_expired');
  }

  const identity = audience === 'euchre' && options.environment === 'staging'
    ? euchreStagingIdentity(record.identity)
    : record.identity;

  let claim;
  try {
    claim = await store.setJSON(authorizationClaimKey(code), {
      audience,
      claimedAt: new Date(options.now ?? Date.now()).toISOString(),
    }, { onlyIfNew: true });
  } catch {
    throw new SharedAccountContractError('Account authorization storage is temporarily unavailable. Try again.', 503, 'authorization_storage_unavailable');
  }
  if (claim?.modified === false) {
    throw new SharedAccountContractError('That account authorization was already used.', 409, 'authorization_replayed');
  }

  return identity;
}

function configuredGameSecret(audience) {
  const variableName = GAME_SECRET_ENVIRONMENT_KEYS[audience];
  return String(process.env[variableName] || '').trim();
}

export function validateGameAuthorizationCaller(event, audienceValue, options = {}) {
  const audience = normalizeGameAudience(audienceValue);
  const secret = audience ? configuredGameSecret(audience) : '';
  if (!audience) {
    throw new SharedAccountContractError('Choose a supported game audience.', 400, 'invalid_audience');
  }
  if (secret.length < 32) {
    throw new SharedAccountContractError('Shared account authorization is not configured for this game.', 503, 'authorization_unconfigured');
  }

  const authorization = String(event.headers?.authorization || event.headers?.Authorization || '');
  const provided = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const providedBuffer = Buffer.from(provided);

  const matchesSecret = (expected) => {
    const expectedBuffer = Buffer.from(expected);
    return expectedBuffer.length === providedBuffer.length
      && timingSafeEqual(expectedBuffer, providedBuffer);
  };

  const productionAuthorized = matchesSecret(secret);

  // Optional, independently revocable Euchre-only staging credential.
  const stagingSecret = audience === 'euchre'
    ? String(process.env.SHARED_ACCOUNT_EUCHRE_STAGING_SECRET || '').trim()
    : '';

  const stagingAuthorized = stagingSecret.length >= 32
    && stagingSecret !== secret
    && matchesSecret(stagingSecret);

  if (!productionAuthorized && !stagingAuthorized) {
    throw new SharedAccountContractError(
      'Game authorization credentials were rejected.',
      401,
      'game_not_authorized',
    );
  }

  return options.withEnvironment
    ? { audience, environment: stagingAuthorized ? 'staging' : 'production' }
    : audience;
}
