import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  generateKeyPairSync,
  sign,
} from 'node:crypto';

import {
  ISSUER,
  AUDIENCE,
  JWKS_URL,
  createGitHubKeyLoader,
  verifyGoogleReportingIdentity,
} from '../netlify/functions/_google-reporting-oidc.mjs';

const NOW = 1796644800;

const REPO =
  'mehdizerradzeno-hub/1v1tournaments-org';

const WORKFLOW =
  `${REPO}/.github/workflows/google-reporting.yml@refs/heads/main`;

const { privateKey, publicKey } = generateKeyPairSync(
  'rsa',
  { modulusLength: 2048 }
);

const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'synthetic-key',
  alg: 'RS256',
  use: 'sig',
};

const claims = {
  iss: ISSUER,
  aud: AUDIENCE,
  repository: REPO,
  repository_id: '1288477312',
  repository_owner_id: '291412091',
  ref: 'refs/heads/main',
  workflow_ref: WORKFLOW,
  job_workflow_ref: WORKFLOW,
  event_name: 'workflow_dispatch',
  iat: NOW - 10,
  nbf: NOW - 10,
  exp: NOW + 290,
  jti: 'synthetic-token-id',
  sha: 'a'.repeat(40),
  run_number: '5',
  run_attempt: '1',
  run_id: '1234567890',
};

function encode(value) {
  return Buffer.from(
    JSON.stringify(value)
  ).toString('base64url');
}

function token(overrides = {}, headers = {}) {
  const head = encode({
    alg: 'RS256',
    kid: jwk.kid,
    ...headers,
  });

  const body = encode({
    ...claims,
    ...overrides,
  });

  const input = `${head}.${body}`;

  const signature = sign(
    'RSA-SHA256',
    Buffer.from(input),
    privateKey
  ).toString('base64url');

  return `Bearer ${input}.${signature}`;
}

const options = {
  now: NOW,
  loadKeys: async () => [jwk],
};

test('valid workflow receives minimal verified identity', async () => {
  const identity = await verifyGoogleReportingIdentity(
    token(), options
  );

  assert.equal(identity.runNumber, 5);
  assert.equal(identity.runAttempt, 1);
  assert.equal(identity.runId, 1234567890);
  assert.equal(identity.commit, 'a'.repeat(40));
  assert.match(identity.tokenDigest, /^[a-f0-9]{64}$/);
  assert.equal(identity.jti, undefined);
});

const invalidClaims = [
  ['incorrect issuer', { iss: 'https://example.invalid' }],
  ['incorrect audience', { aud: 'another-service' }],
  ['multiple audiences', { aud: [AUDIENCE, 'other'] }],
  ['incorrect repository', { repository: 'other/repo' }],
  ['incorrect repository ID', { repository_id: '123' }],
  ['incorrect owner ID', { repository_owner_id: '123' }],
  ['incorrect branch', { ref: 'refs/heads/dev' }],
  ['incorrect workflow', { workflow_ref: 'other' }],
  ['incorrect reusable workflow', { job_workflow_ref: 'other' }],
  ['pull request trigger', { event_name: 'pull_request' }],
  ['push trigger', { event_name: 'push' }],
  ['workflow run trigger', { event_name: 'workflow_run' }],
  ['pull request target trigger', { event_name: 'pull_request_target' }],
  ['repository dispatch trigger', { event_name: 'repository_dispatch' }],
  ['expired token', { exp: NOW }],
  ['future issue time', { iat: NOW + 60 }],
  ['future validity', { nbf: NOW + 60 }],
  ['excessive lifetime', { exp: NOW + 3600 }],
  ['invalid run number', { run_number: '0' }],
  ['invalid run attempt', { run_attempt: 'NaN' }],
  ['invalid run ID', { run_id: 'not-a-number' }],
  ['missing token ID', { jti: null }],
  ['invalid commit', { sha: 'invalid' }],
];

for (const [name, overrides] of invalidClaims) {
  test(`rejects ${name}`, async () => {
    await assert.rejects(
      verifyGoogleReportingIdentity(token(overrides), options)
    );
  });
}

test('rejects missing authorization', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(null, options)
  );
});

test('rejects oversized authorization', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(
      'Bearer ' + 'a'.repeat(17000), options
    )
  );
});

test('rejects unsigned and unexpected algorithms', async () => {
  for (const alg of ['none', 'HS256']) {
    await assert.rejects(
      verifyGoogleReportingIdentity(
        token({}, { alg }), options
      )
    );
  }
});

test('rejects attacker-selected key URLs', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(
      token({}, { jku: 'https://example.invalid' }),
      options
    )
  );
});

test('rejects unknown signing key', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(
      token({}, { kid: 'unknown' }), options
    )
  );
});

test('rejects modified signature', async () => {
  const parts = token().split('.');
  const signature = Buffer.from(parts[2], 'base64url');

  signature[0] ^= 1;
  parts[2] = signature.toString('base64url');

  await assert.rejects(
    verifyGoogleReportingIdentity(
      parts.join('.'), options
    )
  );
});

test('rejects modified claims', async () => {
  const parts = token().split('.');

  parts[1] = encode({
    ...claims,
    run_number: '999',
  });

  await assert.rejects(
    verifyGoogleReportingIdentity(
      parts.join('.'), options
    )
  );
});

test('rejects duplicate signing keys', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(token(), {
      ...options,
      loadKeys: async () => [jwk, jwk],
    })
  );
});

test('key loader uses fixed HTTPS source and caches keys', async () => {
  let calls = 0;

  const load = createGitHubKeyLoader({
    clock: () => NOW * 1000,

    fetcher: async (url, options) => {
      calls++;
      assert.equal(url, JWKS_URL);
      assert.equal(options.redirect, 'error');

      return Response.json({ keys: [jwk] });
    },
  });

  await load();
  await load();

  assert.equal(calls, 1);
});

test('key-service failure is closed and throttled', async () => {
  let calls = 0;

  const load = createGitHubKeyLoader({
    clock: () => NOW * 1000,

    fetcher: async () => {
      calls++;
      throw new Error('Synthetic network error');
    },
  });

  await assert.rejects(load());
  await assert.rejects(load());

  assert.equal(calls, 1);
});


test('accepts scheduled reporting from the trusted workflow', async () => {
  const result = await verifyGoogleReportingIdentity(
    token({ event_name: 'schedule' }),
    options
  );

  assert.equal(result.runNumber, 5);
});

test('rejects scheduled reporting from another branch', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(
      token({
        event_name: 'schedule',
        ref: 'refs/heads/dev',
      }),
      options
    )
  );
});

test('rejects scheduled reporting from another workflow', async () => {
  await assert.rejects(
    verifyGoogleReportingIdentity(
      token({
        event_name: 'schedule',
        workflow_ref: 'untrusted-workflow',
      }),
      options
    )
  );
});
