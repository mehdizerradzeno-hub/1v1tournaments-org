import { redactVenueAccount } from './_tournament-roster.mjs';
import { randomUUID } from 'node:crypto';

import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';

import {
  accountCanonicalId,
  cleanEmail,
  clearSessionCookie,
  createPasswordRecord,
  createSession,
  deleteAccountRecord,
  deleteSession,
  deleteSessionsForAccount,
  getAccountFromEvent,
  getAccountByEmail,
  getSessionId,
  markAccountDeleted,
  isEmailLike,
  PlayerUsernameError,
  playerUsernameForAccount,
  publicAccount,
  releasePlayerUsernameReservation,
  reservePlayerUsername,
  saveAccount,
  sessionCookie,
  verifyPassword,
  withCookie,
} from './_account-utils.mjs';
import { canManageTournaments } from './_host-auth.mjs';
import { deleteCanonicalAccountFootprint } from './_account-deletion.mjs';
import { hubFriendsEnabled } from './_friends-authority.mjs';
import { deleteFriendsForAccount as deleteDurableFriendsForAccount } from './_friends-production-authority.mjs';
import {
  consumePlayerEmailCode,
  emailProviderConfigured,
  issuePlayerEmailCode,
} from './_player-email.mjs';
import { emailVerificationEvidenceForAccount } from './_email-verification.mjs';
import { enforceRateLimit } from './_rate-limit.mjs';
import {
  getOptionalAnalyticsPreference,
  publicOptionalAnalyticsPreference,
  setOptionalAnalyticsPreference,
  syncOptionalAnalyticsConsent,
} from './_optional-analytics-preferences.mjs';

const headers = {
  'Cache-Control': 'private, no-store',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Credentials': 'true',
  'Content-Type': 'application/json',
};

function json(statusCode, body) {
  return {
    statusCode,
    headers,
    body: JSON.stringify(body),
  };
}

function rateLimited(result, message) {
  return {
    statusCode: 429,
    headers: {
      ...headers,
      'Retry-After': String(result.retryAfterSeconds),
    },
    body: JSON.stringify({ error: message }),
  };
}

function requirePassword(value, confirmation) {
  const password = String(value || '');
  const confirmPassword = String(confirmation || '');

  if (password.length < 8) {
    return { error: 'Use at least 8 characters for your account password.' };
  }

  if (!/[0-9\W_]/.test(password)) {
    return { error: 'Include at least one number or symbol in your account password.' };
  }

  if (password !== confirmPassword) {
    return { error: 'Enter the same password in both password fields.' };
  }

  return { password };
}

function publicPlayerAccount(account) {
  const publicProfile = publicAccount(account);

  if (!publicProfile) {
    return null;
  }

  return {
    ...publicProfile,
    hostApproved: canManageTournaments(account),
  };
}

export async function createAccount(payload, options = {}) {
  const email = cleanEmail(payload.contactEmail || payload.email);
  const requestedUsername = payload.username || payload.playerHandle;
  const passwordCheck = requirePassword(payload.password, payload.confirmPassword);

  if (!isEmailLike(email)) {
    return json(400, { error: 'Enter a valid email for this account.' });
  }

  if (passwordCheck.error) {
    return json(400, { error: passwordCheck.error });
  }

  const resolveAccount = options.getAccountByEmail || getAccountByEmail;
  const reserveUsername = options.reservePlayerUsername || reservePlayerUsername;
  const releaseUsername = options.releasePlayerUsernameReservation || releasePlayerUsernameReservation;
  const persistAccount = options.saveAccount || saveAccount;
  const startSession = options.createSession || createSession;
  const providerConfigured = options.emailProviderConfigured || emailProviderConfigured;
  const issueEmailCode = options.issuePlayerEmailCode || issuePlayerEmailCode;
  const existing = await resolveAccount(email);

  if (existing) {
    return json(409, { error: 'That email already has a player account. Sign in instead.' });
  }

  const now = new Date().toISOString();
  const accountId = `acct_${randomUUID()}`;
  const username = playerUsernameForAccount({ playerHandle: requestedUsername });
  if (!username) {
    return json(400, {
      error: 'Choose a username with 3-20 letters, numbers, or underscores.',
      code: 'invalid_username',
    });
  }
  const account = {
    id: accountId,
    canonicalAccountId: accountId,
    email,
    // Username is deliberately the only public name for newly created
    // accounts. Keep playerName populated for the existing event schema.
    playerName: username,
    playerHandle: username,
    usernameClaimedAt: now,
    // A deployment flag or browser payload must never auto-verify a new email.
    // Historical accounts retain their existing login flag and are handled
    // separately by the additive verification provenance contract.
    emailVerified: false,
    password: createPasswordRecord(passwordCheck.password),
    createdAt: now,
    updatedAt: now,
  };

  try {
    await reserveUsername(username, account);
  } catch (error) {
    if (error instanceof PlayerUsernameError) {
      return json(error.statusCode, { error: error.message, code: error.code });
    }
    throw error;
  }

  try {
    await persistAccount(account, {
      onlyIfNew: true,
      metadata: {
        accountId: account.id,
        email,
        playerName: username,
        createdAt: account.createdAt,
      },
    });
  } catch (error) {
    // An account write that failed after a reservation must not strand an
    // otherwise available username. Never release a reservation we do not own.
    await releaseUsername(username, account).catch(() => {});
    throw error;
  }

  const session = await startSession(account);

  let verificationDelivery = null;

  if (!account.emailVerified && providerConfigured()) {
    verificationDelivery = await issueEmailCode({
      email: account.email,
      playerName: account.playerName,
      purpose: 'verify-email',
      canonicalAccountId: accountCanonicalId(account),
    }).catch(() => ({ error: 'Verification email could not be sent. Request another code.', ok: false }));
  }

  return withCookie(json(201, {
    ok: true,
    account: publicPlayerAccount(account),
    verificationRequired: !account.emailVerified,
    verificationDelivery,
  }), sessionCookie(session.token || session.id));
}

export async function changeUsername(event, payload, options = {}) {
  const resolveAccount = options.getAccountFromEvent || getAccountFromEvent;
  const reserveUsername = options.reservePlayerUsername || reservePlayerUsername;
  const releaseUsername = options.releasePlayerUsernameReservation || releasePlayerUsernameReservation;
  const persistAccount = options.saveAccount || saveAccount;
  const startSession = options.createSession || createSession;
  const account = await resolveAccount(event);

  if (!account) {
    return json(401, { error: 'Sign in before changing your username.' });
  }

  const previousUsername = playerUsernameForAccount(account);
  const username = playerUsernameForAccount({ playerHandle: payload.username || payload.playerHandle });
  if (!username) {
    return json(400, {
      error: 'Choose a username with 3-20 letters, numbers, or underscores.',
      code: 'invalid_username',
    });
  }

  try {
    await reserveUsername(username, account);
  } catch (error) {
    if (error instanceof PlayerUsernameError) {
      return json(error.statusCode, { error: error.message, code: error.code });
    }
    throw error;
  }

  const now = new Date().toISOString();
  const updated = {
    ...account,
    playerHandle: username,
    playerName: username,
    usernameClaimedAt: account.usernameClaimedAt || now,
    usernameChangedAt: now,
    updatedAt: now,
  };

  try {
    await persistAccount(updated);
  } catch (error) {
    if (username !== previousUsername) {
      await releaseUsername(username, account).catch(() => {});
    }
    throw error;
  }

  if (previousUsername && previousUsername !== username) {
    try {
      await releaseUsername(previousUsername, account);
    } catch (_error) {
      // The new public identity is already durable. Keep it correct and leave
      // a failed old-name cleanup recoverable rather than rolling it back.
      console.error('Player username release failed after a rename', {
        canonicalAccountId: account.canonicalAccountId || account.id,
      });
    }
  }

  const session = await startSession(updated);
  return withCookie(
    json(200, { ok: true, account: publicPlayerAccount(updated) }),
    sessionCookie(session.token || session.id),
  );
}

export async function loginAccount(payload, options = {}) {
  const email = cleanEmail(payload.contactEmail || payload.email);
  const password = String(payload.password || '');

  if (!isEmailLike(email) || !password) {
    return json(400, { error: 'Enter your account email and password.' });
  }

  const resolveAccount = options.getAccountByEmail || getAccountByEmail;
  const startSession = options.createSession || createSession;
  const account = await resolveAccount(email);

  if (!account || !verifyPassword(password, account.password)) {
    return json(401, { error: 'That email and password did not match a player account.' });
  }

  const session = await startSession(account);

  return withCookie(
    json(200, { ok: true, account: publicPlayerAccount(account) }),
    sessionCookie(session.token || session.id),
  );
}

async function logoutAccount(event) {
  await deleteSession(getSessionId(event), { revoke: true });

  return withCookie(json(200, { ok: true, account: null }), clearSessionCookie());
}

export async function deleteAccount(event, payload, options = {}) {
  const resolveAccount =
    options.getAccountFromEvent || getAccountFromEvent;
  const cleanupAccount =
    options.deleteCanonicalAccountFootprint || deleteCanonicalAccountFootprint;
  const tombstoneAccount =
    options.markAccountDeleted || markAccountDeleted;
  const removeSessions =
    options.deleteSessionsForAccount || deleteSessionsForAccount;
  const removeAccount =
    options.deleteAccountRecord || deleteAccountRecord;
  const releaseUsername = options.releasePlayerUsernameReservation || releasePlayerUsernameReservation;
  const deleteFriends = options.deleteFriendsForAccount
    || (hubFriendsEnabled(options.env || process.env) ? deleteDurableFriendsForAccount : null);

  const account = await resolveAccount(event);

  if (!account) {
    return json(401, { error: 'Sign in before deleting your account.' });
  }

  if (String(payload.confirmation || '').trim().toUpperCase() !== 'DELETE') {
    return json(400, { error: 'Type DELETE to confirm account deletion.' });
  }

  const canonicalAccountId = account.canonicalAccountId || account.id;

  const cleanup = await cleanupAccount(account, {
    ...options,
    redactVenueAccount: options.redactVenueAccount || redactVenueAccount,
    ...(deleteFriends ? { deleteFriendsForAccount: deleteFriends } : {}),
  });

  // Prevent a recently issued signed session from being accepted through
  // the short propagation-grace fallback after deletion.
  await tombstoneAccount(account.id);

  await removeSessions(account.id);
  await removeAccount(account);
  await releaseUsername(account.playerHandle, account).catch(() => {});

  return withCookie(
    json(200, {
      ok: true,
      account: null,
      deleted: true,
      canonicalAccountId,
      cleanup,
      message:
        'Your 1v1 account credentials have been deleted. Historical competitive results may remain after identifying account information is removed.',
    }),
    clearSessionCookie(),
  );
}

export async function setOptionalAnalyticsConsent(event, payload, options = {}) {
  const resolveAccount = options.getAccountFromEvent || getAccountFromEvent;
  const account = await resolveAccount(event);
  if (!account) return json(401, { error: 'Sign in before changing analytics preferences.' });

  const consent = String(payload.consent || '').trim().toLowerCase();
  if (consent !== 'granted' && consent !== 'denied') {
    return json(400, { error: 'Choose whether optional analytics is allowed.' });
  }

  const preference = await (options.setOptionalAnalyticsPreference || setOptionalAnalyticsPreference)(
    account,
    consent,
    options,
  );
  const synchronization = await (options.syncOptionalAnalyticsConsent || syncOptionalAnalyticsConsent)(
      account.canonicalAccountId || account.id,
      consent,
      options,
    );

  return json(200, {
    ok: true,
    account: publicPlayerAccount(account),
    optionalAnalytics: publicOptionalAnalyticsPreference(preference),
    synchronization,
  });
}

export async function requestEmailCode(payload, purpose, options = {}) {
  const email = cleanEmail(payload.contactEmail || payload.email);
  const resolveAccount = options.getAccountByEmail || getAccountByEmail;
  const issueCode = options.issuePlayerEmailCode || issuePlayerEmailCode;
  const providerConfigured = options.emailProviderConfigured || emailProviderConfigured;
  const account = isEmailLike(email) ? await resolveAccount(email) : null;

  if (account) {
    try {
      await issueCode({
        email,
        playerName: account.playerName,
        purpose,
        ...(purpose === 'verify-email' ? { canonicalAccountId: accountCanonicalId(account) } : {}),
        recoveryPath: purpose === 'reset-password' ? payload.recoveryPath : undefined,
      });
    } catch {
      const logError = options.logError || console.error;
      logError('Player email delivery failed', { purpose });
    }
  }

  const configured = providerConfigured();
  const recoveryMessage = purpose === 'reset-password'
    ? 'If that player account exists, a password reset link was sent.'
    : 'If that player account exists, a verification code was sent.';

  return json(200, {
    ok: true,
    configured,
    message: configured
      ? recoveryMessage
      : 'Email recovery is not configured yet. Contact the tournament host.',
  });
}

export async function verifyAccountEmail(payload, options = {}) {
  const email = cleanEmail(payload.contactEmail || payload.email);
  const resolveAccount = options.getAccountByEmail || getAccountByEmail;
  const consumeCode = options.consumePlayerEmailCode || consumePlayerEmailCode;
  const persistAccount = options.saveAccount || saveAccount;
  const account = await resolveAccount(email);
  const valid = account && await consumeCode({
    code: payload.code,
    email,
    purpose: 'verify-email',
    canonicalAccountId: accountCanonicalId(account),
  });

  if (!valid) {
    return json(400, { error: 'That verification code is invalid or expired.' });
  }

  const now = new Date(options.now?.() ?? Date.now()).toISOString();
  const updated = {
    ...account,
    emailVerified: true,
    emailVerification: emailVerificationEvidenceForAccount(account, now),
    updatedAt: now,
  };

  await persistAccount(updated);
  return json(200, { ok: true, account: publicPlayerAccount(updated) });
}

export async function resetAccountPassword(payload, options = {}) {
  const email = cleanEmail(payload.contactEmail || payload.email);
  const passwordCheck = requirePassword(payload.password, payload.confirmPassword);

  if (passwordCheck.error) {
    return json(400, { error: passwordCheck.error });
  }

  const resolveAccount = options.getAccountByEmail || getAccountByEmail;
  const consumeCode = options.consumePlayerEmailCode || consumePlayerEmailCode;
  const persistAccount = options.saveAccount || saveAccount;
  const removeSessions = options.deleteSessionsForAccount || deleteSessionsForAccount;
  const hashPassword = options.createPasswordRecord || createPasswordRecord;
  const logError = options.logError || console.error;
  const account = await resolveAccount(email);
  const valid = account && await consumeCode({
    code: payload.code,
    email,
    purpose: 'reset-password',
    token: payload.token,
  });

  if (!valid) {
    return json(400, { error: 'That recovery code is invalid or expired.' });
  }

  const updated = {
    ...account,
    password: hashPassword(passwordCheck.password),
    passwordChangedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await persistAccount(updated);
  try {
    await removeSessions(updated.id);
  } catch {
    // Password changes invalidate older sessions independently. Do not tell a
    // player their single-use reset failed after the new password was saved.
    logError('Player session cleanup failed after password reset');
  }

  return withCookie(
    json(200, {
      ok: true,
      account: null,
      message: 'Password updated. Sign in with your new password.',
    }),
    clearSessionCookie(),
  );
}

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handlePlayerAccountEvent);
}

export async function handlePlayerAccountEvent(event) {
  if (event.httpMethod === 'OPTIONS') {
    return json(204, {});
  }

  if (event.httpMethod === 'GET') {
    const account = await getAccountFromEvent(event);

    return json(200, {
      ok: true,
      account: publicPlayerAccount(account),
      optionalAnalytics: account
        ? await getOptionalAnalyticsPreference(account).then(publicOptionalAnalyticsPreference).catch(() => ({
          policyVersion: '2026-12-04',
          consent: 'undecided',
          updatedAt: null,
        }))
        : null,
      capabilities: {
        emailRecovery: emailProviderConfigured(),
      },
    });
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use GET for the current account or POST to create, sign in, or sign out.' });
  }

  let payload;

  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Account payload must be valid JSON.' });
  }

  try {
    const email = cleanEmail(payload.contactEmail || payload.email);
    const limits = {
      create: { limit: 5, windowMs: 60 * 60 * 1000 },
      login: { limit: 10, windowMs: 15 * 60 * 1000 },
      'request-password-reset': { limit: 5, windowMs: 60 * 60 * 1000 },
      'request-email-verification': { limit: 5, windowMs: 60 * 60 * 1000 },
      'reset-password': { limit: 8, windowMs: 60 * 60 * 1000 },
      'verify-email': { limit: 8, windowMs: 60 * 60 * 1000 },
      'claim-username': { limit: 20, windowMs: 60 * 60 * 1000 },
      'change-username': { limit: 20, windowMs: 60 * 60 * 1000 },
      'set-optional-analytics': { limit: 20, windowMs: 60 * 60 * 1000 },
    };
    const rateLimit = limits[payload.action];

    if (rateLimit) {
      const limitResult = await enforceRateLimit(event, {
        action: payload.action,
        identity: email,
        ...rateLimit,
      });

      if (!limitResult.allowed) {
        return rateLimited(limitResult, 'Too many account attempts. Wait a few minutes and try again.');
      }
    }

    if (payload.action === 'create') {
      return createAccount(payload);
    }

    if (payload.action === 'change-username' || payload.action === 'claim-username') {
      return changeUsername(event, payload);
    }

    if (payload.action === 'login') {
      return loginAccount(payload);
    }

    if (payload.action === 'logout') {
      return logoutAccount(event);
    }

    if (payload.action === 'delete-account') {
      return await deleteAccount(event, payload);
    }

    if (payload.action === 'set-optional-analytics') {
      return setOptionalAnalyticsConsent(event, payload);
    }

    if (payload.action === 'request-password-reset') {
      return requestEmailCode(payload, 'reset-password');
    }

    if (payload.action === 'reset-password') {
      // Await inside this try block so a runtime storage failure becomes the
      // controlled JSON error below instead of escaping as a platform 502.
      return await resetAccountPassword(payload);
    }

    if (payload.action === 'request-email-verification') {
      return requestEmailCode(payload, 'verify-email');
    }

    if (payload.action === 'verify-email') {
      return verifyAccountEmail(payload);
    }

    return json(400, { error: 'Choose a supported player account action.' });
  } catch (error) {
    if (error.code === 'roster_busy') return json(409, { code: error.code, error: error.message });
    if (['roster_uncertain', 'roster_unavailable'].includes(error.code)) return json(503, { code: error.code, error: error.message });
    console.error('Player account action failed', error);
    return json(500, { error: 'Player accounts are not available yet.' });
  }
}
