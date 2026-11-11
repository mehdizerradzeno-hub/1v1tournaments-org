import { connectLambda } from '@netlify/blobs';

import { getAccountFromEvent } from './_account-utils.mjs';
import {
  SharedAccountContractError,
  createGameAuthorization,
  exchangeGameAuthorization,
  resolveGameAccountIdentities,
  sharedIdentityForAccount,
  validateGameAuthorizationCaller,
  enrollEuchreStagingAccount,
  approvedEuchreStagingIdentityKeys,
  euchreStagingIdentity,
} from './_shared-account-utils.mjs';

const headers = {
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function json(statusCode, body) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

function parseBody(event) {
  try {
    return JSON.parse(event.body || '{}');
  } catch {
    return null;
  }
}

export async function handleSharedAccountRequest(event, dependencies = {}) {
  const resolveAccount = dependencies.getAccountFromEvent || getAccountFromEvent;
  const resolveIdentity = dependencies.sharedIdentityForAccount || sharedIdentityForAccount;
  const issueAuthorization = dependencies.createGameAuthorization || createGameAuthorization;
  const exchangeAuthorization = dependencies.exchangeGameAuthorization || exchangeGameAuthorization;
  const resolveGameIdentities = dependencies.resolveGameAccountIdentities || resolveGameAccountIdentities;
  const authorizeGame = dependencies.validateGameAuthorizationCaller || validateGameAuthorizationCaller;
  const enrollStagingAccount = dependencies.enrollEuchreStagingAccount || enrollEuchreStagingAccount;
  const approvedStagingKeys = dependencies.approvedEuchreStagingIdentityKeys || approvedEuchreStagingIdentityKeys;

  if (event.httpMethod === 'OPTIONS') return json(204, {});

  if (event.httpMethod === 'GET') {
    const account = await resolveAccount(event);
    if (!account) return json(401, { error: 'Sign in to load your shared 1v1 identity.' });
    return json(200, { ok: true, identity: await resolveIdentity(account) });
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use GET for shared identity or POST for game authorization.' });
  }

  const payload = parseBody(event);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json(400, { error: 'Shared account payload must be a JSON object.' });
  }

  if (payload.action === 'issue-game-authorization') {
    const account = await resolveAccount(event);
    if (!account) return json(401, { error: 'Sign in before authorizing a game.' });
    const identity = await resolveIdentity(account);
    const requestedEnvironment = payload.environment ?? 'production';

    if (
      requestedEnvironment !== 'production'
      && !(payload.audience === 'euchre' && requestedEnvironment === 'staging')
    ) {
      return json(400, { error: 'Unsupported game authorization environment.' });
    }

    const authorization = await issueAuthorization(identity, payload.audience, {
      environment: requestedEnvironment,
    });
    return json(201, { ok: true, authorization });
  }

  if (payload.action === 'exchange-game-authorization') {
    const validated = authorizeGame(
      event,
      payload.audience,
      { withEnvironment: true },
    );

    // Existing injected test validators return the audience string.
    const audience = typeof validated === 'string'
      ? validated
      : validated.audience;

    const environment = typeof validated === 'string'
      ? 'production'
      : validated.environment;

    if (payload.environment != null && payload.environment !== environment) {
      throw new SharedAccountContractError('Game credentials belong to a different environment.', 403, 'wrong_environment');
    }

    let identity = await exchangeAuthorization(
      payload.authorizationCode,
      audience,
      { environment },
    );

    if (audience === 'euchre' && environment === 'staging') {
      // Recheck the authoritative account after consuming the code. A stale
      // code snapshot must not reenroll a missing, deleted, or unverified user.
      const current = await resolveGameIdentities(
        [identity.canonicalAccountId], audience, { canonicalOnly: true },
      );
      identity = euchreStagingIdentity(current.find(
        (value) => value.canonicalAccountId === identity.canonicalAccountId,
      ));
      await enrollStagingAccount(identity);
    }

    return json(200, {
      ok: true, identity,
      ...(audience === 'euchre' && environment === 'staging' ? { environment: 'staging' } : {}),
    });
  }

  if (payload.action === 'resolve-game-identities') {
    const validated = authorizeGame(
      event,
      payload.audience,
      { withEnvironment: true },
    );

    const audience = typeof validated === 'string'
      ? validated
      : validated.audience;

    const environment = typeof validated === 'string'
      ? 'production'
      : validated.environment;

    if (payload.environment != null && payload.environment !== environment) {
      throw new SharedAccountContractError('Game credentials belong to a different environment.', 403, 'wrong_environment');
    }

    const identityKeys = audience === 'euchre' && environment === 'staging'
      ? await approvedStagingKeys(payload.identityKeys)
      : payload.identityKeys;

    const staging = audience === 'euchre' && environment === 'staging';
    let identities = await resolveGameIdentities(
      identityKeys, audience, ...(staging ? [{ canonicalOnly: true }] : []),
    );
    if (staging) {
      const approved = new Set(identityKeys);
      identities = identities
        .filter((identity) => approved.has(identity.canonicalAccountId))
        .map(euchreStagingIdentity);
    }
    return json(200, { ok: true, identities, ...(staging ? { environment: 'staging' } : {}) });
  }

  return json(400, { error: 'Choose a supported shared account action.' });
}

export async function handler(event) {
  if (event.blobs) connectLambda(event);

  try {
    return await handleSharedAccountRequest(event);
  } catch (error) {
    if (error instanceof SharedAccountContractError) {
      return json(error.statusCode, { error: error.message, code: error.code });
    }
    console.error('Shared account authorization failed', error);
    return json(500, { error: 'Shared account authorization is not available yet.' });
  }
}
