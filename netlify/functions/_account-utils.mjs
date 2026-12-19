import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { Buffer } from 'node:buffer';

import { getStore } from '@netlify/blobs';
import { emailVerificationForAccount } from './_email-verification.mjs';

export const PLAYER_SESSION_COOKIE = 'one_v_one_player_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const SESSION_PROPAGATION_GRACE_MS = 5 * 60 * 1000;
const SESSION_TOKEN_PREFIX = 'v1';
const MAX_SESSION_TOKEN_LENGTH = 4096;
const MAX_FIELD_LENGTH = 500;
export const PLAYER_USERNAME_MIN_LENGTH = 3;
export const PLAYER_USERNAME_MAX_LENGTH = 20;
const SESSION_CLEANUP_BATCH_SIZE = 12;
const IMMEDIATE_READ_RETRY_DELAYS_MS = [0, 75, 150, 300, 600, 1200];

export class PlayerUsernameError extends Error {
  constructor(message, statusCode = 400, code = 'invalid_username') {
    super(message);
    this.name = 'PlayerUsernameError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function getStoreWithFallback(name, options = {}) {
  const createStore = options.getStore || getStore;
  const siteID = options.siteID || process.env.BLOBS_SITE_ID || process.env.NETLIFY_SITE_ID;
  const token = options.token || process.env.BLOBS_TOKEN || process.env.NETLIFY_AUTH_TOKEN;

  try {
    // Netlify's connected runtime context includes the uncached edge URL that
    // strong-consistency reads require. Prefer it even when credential env
    // variables are also present.
    return options.consistency === 'strong'
      ? createStore({ name, consistency: 'strong' })
      : createStore(name);
  } catch (error) {
    if (siteID && token) {
      return createStore({
        name,
        siteID,
        token,
        ...(options.consistency === 'strong'
          ? { consistency: 'strong' }
          : {}),
      });
    }

    throw error;
  }
}

function wait(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export async function getJsonWithRetry(store, key, options = {}) {
  const delays = options.delays || IMMEDIATE_READ_RETRY_DELAYS_MS;

  for (const delayMs of delays) {
    if (delayMs > 0) {
      await wait(delayMs);
    }

    const value = await store.get(key, { type: 'json' });

    if (value) {
      return value;
    }
  }

  return null;
}

export function cleanText(value) {
  return String(value || '').trim().slice(0, MAX_FIELD_LENGTH);
}

export function cleanEmail(value) {
  return cleanText(value).toLowerCase();
}

export function isEmailLike(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * The public username is one portable identity for Spades, Euchre, and
 * Tournaments. A leading @ is accepted only as input convenience; it is never
 * stored and does not form part of the username.
 */
export function normalizePlayerUsername(value) {
  return cleanText(value).replace(/^@/, '').toLowerCase();
}

export function validatePlayerUsername(value) {
  const username = normalizePlayerUsername(value);

  if (
    username.length < PLAYER_USERNAME_MIN_LENGTH
    || username.length > PLAYER_USERNAME_MAX_LENGTH
  ) {
    return {
      error: `Username must be ${PLAYER_USERNAME_MIN_LENGTH}-${PLAYER_USERNAME_MAX_LENGTH} characters.`,
      username: '',
    };
  }

  if (!/^[a-z0-9_]+$/.test(username)) {
    return {
      error: 'Username can use letters, numbers, and underscores only.',
      username: '',
    };
  }

  return { error: '', username };
}

export function playerUsernameForAccount(account) {
  const result = validatePlayerUsername(account?.playerHandle);
  return result.username;
}

/** A syntactically valid legacy handle is not a claimed global username. */
export function hasClaimedPlayerUsername(account) {
  return Boolean(playerUsernameForAccount(account) && cleanText(account?.usernameClaimedAt));
}

function identityKey(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 40);
}

export function accountKey(email) {
  return `${identityKey(cleanEmail(email))}.json`;
}

function playerUsernameKey(username) {
  return `by-username/${identityKey(username)}.json`;
}

function usernameReservationOwner(record) {
  return cleanText(record?.canonicalAccountId || record?.accountId);
}

/**
 * Finds old accounts that were created before the username index existed.
 * This slow path prevents a new reservation from silently duplicating a
 * legacy active handle; once a handle is claimed, all later checks use the
 * atomic reservation key below.
 */
export async function findPlayerUsernameOwner(value, options = {}) {
  const { username } = validatePlayerUsername(value);
  if (!username) return null;

  const store = options.store || getStoreWithFallback('player-accounts');
  let cursor;
  do {
    const page = await store.list(cursor ? { cursor } : {});
    const accounts = await Promise.all(
      (page.blobs || []).map((blob) => store.get(blob.key, { type: 'json' })),
    );
    const owner = accounts.find((account) => (
      account
      && !account.deletedAt
      && account.status !== 'deleted'
      && playerUsernameForAccount(account) === username
    ));
    if (owner) return accountCanonicalId(owner);
    cursor = page.hasMore ? cleanText(page.cursor) : '';
  } while (cursor);

  return null;
}

/**
 * Atomically reserves a normalized username. The index contains only public
 * account IDs, never emails or credentials. It deliberately permits its
 * current owner to retry a request without stealing another account's name.
 */
export async function reservePlayerUsername(value, account, options = {}) {
  const { error, username } = validatePlayerUsername(value);
  if (error) throw new PlayerUsernameError(error);

  const canonicalAccountId = accountCanonicalId(account);
  if (!canonicalAccountId) {
    throw new PlayerUsernameError('A valid account is required to reserve a username.', 400, 'invalid_account');
  }

  const findOwner = options.findPlayerUsernameOwner || findPlayerUsernameOwner;
  const existingAccountOwner = await findOwner(username, options.accountLookupOptions || {});
  if (existingAccountOwner && existingAccountOwner !== canonicalAccountId) {
    throw new PlayerUsernameError('That username is already taken.', 409, 'username_taken');
  }
  const store = options.store || getStoreWithFallback('player-account-usernames');
  const key = playerUsernameKey(username);
  const record = {
    accountId: cleanText(account.id),
    canonicalAccountId,
    createdAt: options.createdAt || new Date().toISOString(),
    username,
  };

  try {
    const result = await store.setJSON(key, record, { onlyIfNew: true });
    if (result?.modified === false) throw new Error('Username reservation already exists.');
    return { created: true, username };
  } catch (_errorDuringReservation) {
    const existing = await store.get(key, { type: 'json' }).catch(() => null);
    if (usernameReservationOwner(existing) === canonicalAccountId) {
      return { created: false, username };
    }
    if (existing) {
      throw new PlayerUsernameError('That username is already taken.', 409, 'username_taken');
    }
    throw new PlayerUsernameError(
      'Username registration is temporarily unavailable. Please try again.',
      503,
      'username_unavailable',
    );
  }
}

export async function releasePlayerUsernameReservation(value, account, options = {}) {
  const { username } = validatePlayerUsername(value);
  const canonicalAccountId = accountCanonicalId(account);
  if (!username || !canonicalAccountId) return false;

  const store = options.store || getStoreWithFallback('player-account-usernames');
  const key = playerUsernameKey(username);
  const existing = await store.get(key, { type: 'json' });
  if (usernameReservationOwner(existing) !== canonicalAccountId) return false;

  await store.delete(key);
  return true;
}

export function sessionKey(sessionId) {
  return `${identityKey(sessionId)}.json`;
}

function sessionSigningSecret() {
  return String(process.env.TOURNAMENT_SESSION_SECRET || '').trim();
}

function sessionSignature(encodedPayload, secret) {
  return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
}

export function createSignedSessionToken(session, account) {
  const secret = sessionSigningSecret();

  if (!secret) {
    return '';
  }

  if (secret.length < 32) {
    throw new Error('TOURNAMENT_SESSION_SECRET must contain at least 32 characters.');
  }

  const username = hasClaimedPlayerUsername(account)
    ? playerUsernameForAccount(account)
    : '';

  const payload = {
    accountCreatedAt: account.createdAt,
    accountEmail: account.email,
    accountId: account.id,
    canonicalAccountId: accountCanonicalId(account),
    emailVerified: account.emailVerified !== false,
    expiresAt: session.expiresAt,
    // A signed cookie is integrity-protected but not encrypted. Carry only a
    // claimed public username for the short propagation fallback—never the
    // old free-form playerName.
    playerHandle: username,
    passwordChangedAt: account.passwordChangedAt || '',
    sessionCreatedAt: session.createdAt,
    sessionId: session.id,
    usernameClaimedAt: username ? cleanText(account.usernameClaimedAt) : '',
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = sessionSignature(encodedPayload, secret);

  return `${SESSION_TOKEN_PREFIX}.${encodedPayload}.${signature}`;
}

export function parseSignedSessionToken(token) {
  const secret = sessionSigningSecret();
  const [prefix, encodedPayload, providedSignature, ...extraParts] = String(token || '').split('.');

  if (!secret || prefix !== SESSION_TOKEN_PREFIX || !encodedPayload || !providedSignature || extraParts.length) {
    return null;
  }

  const expectedSignature = Buffer.from(sessionSignature(encodedPayload, secret));
  const actualSignature = Buffer.from(providedSignature);

  if (
    expectedSignature.length !== actualSignature.length
    || !timingSafeEqual(expectedSignature, actualSignature)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    const expiresAt = new Date(payload.expiresAt).getTime();

    if (
      !payload.sessionId
      || !payload.accountId
      || !isEmailLike(payload.accountEmail)
      || !Number.isFinite(expiresAt)
      || expiresAt <= Date.now()
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = '') {
  return String(cookieHeader)
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
    .reduce((cookies, item) => {
      const separatorIndex = item.indexOf('=');
      if (separatorIndex === -1) return cookies;

      const key = item.slice(0, separatorIndex);
      const value = item.slice(separatorIndex + 1);
      cookies[key] = decodeURIComponent(value);
      return cookies;
    }, {});
}

export function getSessionId(event) {
  const cookies = parseCookies(event.headers.cookie || event.headers.Cookie || '');
  return String(cookies[PLAYER_SESSION_COOKIE] || '').trim().slice(0, MAX_SESSION_TOKEN_LENGTH);
}

export function sessionCookie(sessionId) {
  return [
    `${PLAYER_SESSION_COOKIE}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ].join('; ');
}

export function clearSessionCookie() {
  return [
    `${PLAYER_SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=0',
  ].join('; ');
}

export function withCookie(response, cookie) {
  return {
    ...response,
    headers: {
      ...response.headers,
      'Set-Cookie': cookie,
    },
  };
}

function passwordRecord(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');

  return { hash, salt };
}

export function createPasswordRecord(password) {
  return passwordRecord(password);
}

export function verifyPassword(password, storedPassword = {}) {
  if (!storedPassword.hash || !storedPassword.salt) return false;

  const expected = Buffer.from(storedPassword.hash, 'hex');
  const actual = scryptSync(password, storedPassword.salt, 64);

  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export function publicAccount(account) {
  if (!account) return null;

  const username = hasClaimedPlayerUsername(account)
    ? playerUsernameForAccount(account)
    : '';

  return {
    id: account.id,
    canonicalAccountId: account.canonicalAccountId || account.id,
    email: account.email,
    // `playerName` remains on the private record only so historical event
    // data can be read. Never expose it through the current-account API:
    // until a player claims a username, they have no public game identity.
    playerName: username,
    playerHandle: username,
    username,
    usernameRequired: !username,
    emailVerified: account.emailVerified !== false,
    emailVerification: emailVerificationForAccount(account),
    createdAt: account.createdAt,
  };
}

export function accountCanonicalId(account) {
  if (!account) return "";
  const value = typeof account.canonicalAccountId === "string" ? account.canonicalAccountId.trim() : "";
  return value || String(account.id || "").trim();
}

export async function getAccountByEmail(email, options = {}) {
  const accountStore = options.store || getStoreWithFallback('player-accounts');

  if (options.retry) {
    return getJsonWithRetry(accountStore, accountKey(email));
  }

  return accountStore.get(accountKey(email), { type: 'json' });
}

// A username can be reassigned. Check its current owner against the immutable
// account binding before using it as an admission credential.
export async function getBoundPlayerUsername({ email, accountId, canonicalAccountId }, options = {}) {
  if (!email || !accountId || !canonicalAccountId) return '';
  const account = await getAccountByEmail(email, {
    store: options.store || getStoreWithFallback('player-accounts', { consistency: 'strong' }),
  });
  if (!account || account.deletedAt || account.status === 'deleted'
    || account.id !== accountId || accountCanonicalId(account) !== canonicalAccountId) {
    return '';
  }
  return hasClaimedPlayerUsername(account) ? playerUsernameForAccount(account) : '';
}

export async function listAccountsByCanonicalIds(canonicalAccountIds, options = {}) {
  const requestedIds = new Set(
    (Array.isArray(canonicalAccountIds) ? canonicalAccountIds : [])
      .map((value) => cleanText(value))
      .filter(Boolean),
  );
  if (!requestedIds.size) return [];

  const accountStore = options.store || getStoreWithFallback('player-accounts');
  const accounts = new Map();
  let cursor;

  do {
    const page = await accountStore.list(cursor ? { cursor } : {});
    const records = await Promise.all(
      (page.blobs || []).map((blob) =>
        accountStore.get(blob.key, { type: 'json' }),
      ),
    );

    for (const account of records) {
      const canonicalAccountId = accountCanonicalId(account);
      if (requestedIds.has(canonicalAccountId)) {
        accounts.set(canonicalAccountId, account);
      }
    }

    cursor = page.hasMore ? cleanText(page.cursor) : '';
  } while (cursor && accounts.size < requestedIds.size);

  return [...requestedIds]
    .map((canonicalAccountId) => accounts.get(canonicalAccountId))
    .filter(Boolean);
}

export async function saveAccount(account, options = {}) {
  const accountStore = getStoreWithFallback('player-accounts');
  await accountStore.setJSON(accountKey(account.email), account, options);
}

export async function markAccountDeleted(accountId, options = {}) {
  const normalized = cleanText(accountId);
  if (!normalized) return;

  const store = options.store || getStoreWithFallback('player-account-deletions');
  await store.setJSON(`${identityKey(normalized)}.json`, {
    accountId: normalized,
    deletedAt: new Date().toISOString(),
  });
}

export async function isAccountDeleted(accountId, options = {}) {
  const normalized = cleanText(accountId);
  if (!normalized) return false;

  const store = options.store || getStoreWithFallback('player-account-deletions');
  const record = await store.get(`${identityKey(normalized)}.json`, { type: 'json' });
  return Boolean(record);
}


export async function deleteAccountRecord(account, options = {}) {
  if (!account?.email) return;
  const accountStore = options.store || getStoreWithFallback('player-accounts');
  await accountStore.delete(accountKey(account.email));
}

export async function deleteSessionsForAccount(accountId, options = {}) {
  const targetAccountId = cleanText(accountId);
  if (!targetAccountId) return 0;

  const sessionStore = options.store || getStoreWithFallback('player-sessions');
  const requestedBatchSize = Math.floor(Number(options.batchSize) || SESSION_CLEANUP_BATCH_SIZE);
  const batchSize = Math.max(1, Math.min(50, requestedBatchSize));
  let deleted = 0;

  // Netlify Blobs provides an async iterator when paginate is true. Process a
  // page at a time so an account reset does not first collect every session in
  // a growing store. The promise fallback keeps injected test stores simple.
  const listedPages = sessionStore.list({ paginate: true });
  const pages = typeof listedPages?.[Symbol.asyncIterator] === 'function'
    ? listedPages
    : [await listedPages];

  for await (const { blobs = [] } of pages) {
    for (let index = 0; index < blobs.length; index += batchSize) {
      const batch = blobs.slice(index, index + batchSize);
      const sessions = await Promise.all(batch.map(async (blob) => ({
        key: blob.key,
        value: await sessionStore.get(blob.key, { type: 'json' }),
      })));
      const matchingKeys = sessions
        .filter(({ value }) => cleanText(value?.accountId) === targetAccountId)
        .map(({ key }) => key);

      await Promise.all(matchingKeys.map((key) => sessionStore.delete(key)));
      deleted += matchingKeys.length;
    }
  }

  return deleted;
}

export async function createSession(account) {
  const sessionId = randomUUID();
  const now = Date.now();
  const session = {
    id: sessionId,
    accountId: account.id,
    accountEmail: account.email,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_MAX_AGE_SECONDS * 1000).toISOString(),
  };
  const sessionStore = getStoreWithFallback('player-sessions');

  await sessionStore.setJSON(sessionKey(sessionId), session, {
    metadata: {
      accountId: account.id,
      accountEmail: account.email,
      expiresAt: session.expiresAt,
    },
  });

  return {
    ...session,
    token: createSignedSessionToken(session, account),
  };
}

export async function deleteSession(sessionToken, options = {}) {
  if (!sessionToken) return;

  const signedSession = parseSignedSessionToken(sessionToken);
  const sessionId = signedSession?.sessionId || sessionToken;

  const sessionStore = options.store || getStoreWithFallback('player-sessions');
  if (options.revoke && signedSession) {
    // A missing record can mean propagation lag. A signed-out session must be unambiguous.
    await sessionStore.setJSON('revoked/' + sessionKey(sessionId), { expiresAt: signedSession.expiresAt });
  }
  await sessionStore.delete(sessionKey(sessionId));
}

export async function getAccountFromEvent(event, options = {}) {
  const sessionToken = getSessionId(event);
  const smokeProbe = cleanText(event.headers['x-tournament-smoke']);
  const smokeTokenDigest = cleanText(event.headers['x-tournament-smoke-cookie-digest']);
  const logSmokeStage = (stage, detail = {}) => {
    if (!smokeProbe) return;

    console.info('Tournament session smoke', {
      ...detail,
      probe: smokeProbe,
      stage,
    });
  };

  if (!sessionToken) {
    logSmokeStage('session-cookie-missing');
    return null;
  }

  const signedSession = parseSignedSessionToken(sessionToken);
  const sessionId = signedSession?.sessionId || sessionToken;
  const sessionStore = options.sessionStore || getStoreWithFallback('player-sessions');
  if (signedSession && await sessionStore.get('revoked/' + sessionKey(sessionId), { type: 'json' })) return null;
  const storedSession = await getJsonWithRetry(sessionStore, sessionKey(sessionId));
  let session = storedSession;
  const signedSessionCreatedAt = new Date(signedSession?.sessionCreatedAt).getTime();
  const signedSessionInGrace = Boolean(
    signedSession
    && Number.isFinite(signedSessionCreatedAt)
    && signedSessionCreatedAt + SESSION_PROPAGATION_GRACE_MS > Date.now()
  );

  if (!session && signedSessionInGrace) {
    session = {
      accountEmail: signedSession.accountEmail,
      accountId: signedSession.accountId,
      expiresAt: signedSession.expiresAt,
      id: signedSession.sessionId,
    };
  }

  logSmokeStage('session-resolved', {
    signedSessionInGrace,
    signedSessionValid: Boolean(signedSession),
    storedSessionFound: Boolean(storedSession),
    tokenDigestMatches: smokeTokenDigest
      ? identityKey(sessionToken) === smokeTokenDigest
      : null,
    tokenKind: sessionToken.startsWith(`${SESSION_TOKEN_PREFIX}.`) ? 'signed' : 'legacy',
    tokenLength: sessionToken.length,
  });

  if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
    await deleteSession(sessionToken, { store: sessionStore });
    logSmokeStage('session-rejected');
    return null;
  }

  if (await isAccountDeleted(session.accountId, {
    store: options.deletionStore,
  })) {
    await deleteSession(sessionToken, { store: sessionStore });
    logSmokeStage('account-deleted');
    return null;
  }

  const account = await getAccountByEmail(session.accountEmail, {
    retry: true,
    store: options.accountStore,
  });

  if (!account && signedSessionInGrace && signedSession.accountId === session.accountId) {
    logSmokeStage('signed-claims-fallback');
    return {
      createdAt: signedSession.accountCreatedAt,
      email: signedSession.accountEmail,
      emailVerified: signedSession.emailVerified,
      id: signedSession.accountId,
      canonicalAccountId: signedSession.canonicalAccountId || signedSession.accountId,
      playerHandle: signedSession.playerHandle || '',
      usernameClaimedAt: signedSession.usernameClaimedAt || '',
      passwordChangedAt: signedSession.passwordChangedAt || '',
    };
  }

  if (!account || account.id !== session.accountId) {
    logSmokeStage('account-rejected', { storedAccountFound: Boolean(account) });
    return null;
  }

  const passwordChangedAt = new Date(account.passwordChangedAt || 0).getTime();
  const sessionCreatedAt = new Date(session.createdAt || signedSession?.sessionCreatedAt || 0).getTime();

  if (
    Number.isFinite(passwordChangedAt)
    && passwordChangedAt > 0
    && (!Number.isFinite(sessionCreatedAt) || sessionCreatedAt <= passwordChangedAt)
  ) {
    await deleteSession(sessionToken, { store: sessionStore });
    logSmokeStage('password-changed');
    return null;
  }

  logSmokeStage('stored-account-resolved');
  return account;
}
