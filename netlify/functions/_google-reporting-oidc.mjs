import { Buffer } from 'node:buffer';
import {
  createPublicKey,
  createHash,
  verify,
} from 'node:crypto';

export const ISSUER =
  'https://token.actions.githubusercontent.com';

export const AUDIENCE =
  'https://1v1tournaments.org/google-reporting-upload/v1';

export const JWKS_URL =
  `${ISSUER}/.well-known/jwks`;

const REPOSITORY =
  'mehdizerradzeno-hub/1v1tournaments-org';

const WORKFLOW =
  `${REPOSITORY}/.github/workflows/google-reporting.yml@refs/heads/main`;

const REQUIRED_CLAIMS = Object.freeze({
  iss: ISSUER,
  aud: AUDIENCE,
  repository: REPOSITORY,
  repository_id: '1288477312',
  repository_owner_id: '291412091',
  ref: 'refs/heads/main',
  workflow_ref: WORKFLOW,
});

function reject() {
  throw new Error('Invalid reporting identity.');
}

function decodeSegment(segment) {
  if (
    typeof segment !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(segment)
  ) reject();

  const bytes = Buffer.from(segment, 'base64url');

  if (bytes.toString('base64url') !== segment) {
    reject();
  }

  return bytes;
}

function decodeObject(segment) {
  const object = JSON.parse(
    decodeSegment(segment).toString('utf8')
  );

  if (
    !object ||
    typeof object !== 'object' ||
    Array.isArray(object)
  ) reject();

  return object;
}

function positiveInteger(value) {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(value) ||
    !Number.isSafeInteger(Number(value))
  ) reject();

  return Number(value);
}

export function createGitHubKeyLoader({
  fetcher = globalThis.fetch,
  clock = Date.now,
} = {}) {
  let cached = null;
  let expiresAt = 0;
  let retryAfter = 0;
  let pending = null;

  return async function loadKeys() {
    const now = clock();

    if (cached && now < expiresAt) {
      return cached;
    }

    if (pending) return pending;

    if (now < retryAfter) {
      throw new Error('Reporting identity unavailable.');
    }

    pending = (async () => {
      try {
        const response = await fetcher(JWKS_URL, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          headers: {
            Accept: 'application/json',
          },
        });

        if (!response.ok) {
          throw new Error('Key service unavailable.');
        }

        const text = await response.text();

        if (text.length > 131072) reject();

        const data = JSON.parse(text);

        if (
          !Array.isArray(data.keys) ||
          data.keys.length < 1 ||
          data.keys.length > 32
        ) reject();

        cached = data.keys;
        expiresAt = clock() + 300000;

        return cached;
      } catch {
        retryAfter = clock() + 15000;
        throw new Error('Reporting identity unavailable.');
      } finally {
        pending = null;
      }
    })();

    return pending;
  };
}

const loadProductionKeys = createGitHubKeyLoader();

export async function verifyGoogleReportingIdentity(
  authorization,
  {
    loadKeys = loadProductionKeys,
    now = Math.floor(Date.now() / 1000),
  } = {}
) {
  if (
    typeof authorization !== 'string' ||
    authorization.length > 16384
  ) reject();

  const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(
    authorization
  );

  if (!match) reject();

  const parts = match[1].split('.');

  if (parts.length !== 3) reject();

  const [encodedHeader, encodedClaims, encodedSignature] =
    parts;

  const header = decodeObject(encodedHeader);

  if (
    header.alg !== 'RS256' ||
    typeof header.kid !== 'string' ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(header.kid) ||
    'crit' in header ||
    'jku' in header ||
    'jwk' in header ||
    'x5u' in header ||
    'b64' in header
  ) reject();

  const claims = decodeObject(encodedClaims);

  for (const [key, expected] of Object.entries(
    REQUIRED_CLAIMS
  )) {
    if (claims[key] !== expected) reject();
  }

  if (
    !['workflow_dispatch', 'schedule'].includes(
      claims.event_name
    )
  ) reject();

  if (
    claims.job_workflow_ref !== undefined &&
    claims.job_workflow_ref !== WORKFLOW
  ) reject();

  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(claims.iat) ||
    !Number.isSafeInteger(claims.nbf) ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp <= now ||
    claims.iat > now + 30 ||
    claims.nbf > now + 30 ||
    claims.exp <= claims.iat ||
    claims.nbf >= claims.exp ||
    claims.exp - claims.iat > 600 ||
    now - claims.iat > 600
  ) reject();

  if (
    typeof claims.jti !== 'string' ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(claims.jti) ||
    typeof claims.sha !== 'string' ||
    !/^[a-f0-9]{40}$/.test(claims.sha)
  ) reject();

  const runNumber = positiveInteger(claims.run_number);
  const runAttempt = positiveInteger(claims.run_attempt);
  const runId = positiveInteger(claims.run_id);

  const signature = decodeSegment(encodedSignature);

  const keys = await loadKeys();

  if (!Array.isArray(keys)) reject();

  const matches = keys.filter(key =>
    key?.kid === header.kid &&
    key.kty === 'RSA' &&
    (!key.alg || key.alg === 'RS256') &&
    (!key.use || key.use === 'sig')
  );

  if (matches.length !== 1) reject();

  const publicKey = createPublicKey({
    key: matches[0],
    format: 'jwk',
  });

  if (
    publicKey.asymmetricKeyType !== 'rsa' ||
    publicKey.asymmetricKeyDetails?.modulusLength < 2048
  ) reject();

  const valid = verify(
    'RSA-SHA256',
    Buffer.from(`${encodedHeader}.${encodedClaims}`),
    publicKey,
    signature
  );

  if (!valid) reject();

  return Object.freeze({
    runNumber,
    runAttempt,
    runId,
    issuedAt: claims.iat,
    expiresAt: claims.exp,
    commit: claims.sha,
    tokenDigest: createHash('sha256')
      .update(claims.jti)
      .digest('hex'),
  });
}
