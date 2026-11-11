import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateGameAuthorizationCaller,
} from '../netlify/functions/_shared-account-utils.mjs';

const production = 'fixture-euchre-production-secret-aaaaaaaaaaaa';
const staging = 'fixture-euchre-staging-secret-bbbbbbbbbbbb';
const spades = 'fixture-spades-production-secret-ccccccccccc';
const gin = 'fixture-gin-production-secret-dddddddddddd';

const keys = [
  'SHARED_ACCOUNT_EUCHRE_SECRET',
  'SHARED_ACCOUNT_EUCHRE_STAGING_SECRET',
  'SHARED_ACCOUNT_SPADES_SECRET',
  'SHARED_ACCOUNT_GIN_SECRET',
];

function withCredentials(callback) {
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]])
  );

  try {
    for (const key of keys) delete process.env[key];

    process.env.SHARED_ACCOUNT_EUCHRE_SECRET = production;
    process.env.SHARED_ACCOUNT_EUCHRE_STAGING_SECRET = staging;
    process.env.SHARED_ACCOUNT_SPADES_SECRET = spades;
    process.env.SHARED_ACCOUNT_GIN_SECRET = gin;

    callback();
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

function authenticate(token, audience = 'euchre') {
  return validateGameAuthorizationCaller({
    headers: { authorization: `Bearer ${token}` },
  }, audience);
}

function rejects(token, audience = 'euchre', code = 'game_not_authorized') {
  assert.throws(
    () => authenticate(token, audience),
    (error) => error.code === code,
  );
}

test('Production Euchre credential still works', () => {
  withCredentials(() => {
    assert.equal(authenticate(production), 'euchre');
  });
});

test('Independent Euchre staging credential works', () => {
  withCredentials(() => {
    assert.equal(authenticate(staging), 'euchre');
    rejects('invalid-credential');
  });
});

test('Staging credential cannot authenticate as Spades or Gin', () => {
  withCredentials(() => {
    rejects(staging, 'spades');
    rejects(staging, 'gin');
    assert.equal(authenticate(spades, 'spades'), 'spades');
    assert.equal(authenticate(gin, 'gin'), 'gin');
  });
});

test('Revoking staging leaves production authentication working', () => {
  withCredentials(() => {
    assert.equal(authenticate(staging), 'euchre');

    delete process.env.SHARED_ACCOUNT_EUCHRE_STAGING_SECRET;

    rejects(staging);
    assert.equal(authenticate(production), 'euchre');
  });
});

test('Short staging credentials are rejected', () => {
  withCredentials(() => {
    process.env.SHARED_ACCOUNT_EUCHRE_STAGING_SECRET = 'short';
    rejects('short');
    assert.equal(authenticate(production), 'euchre');
  });
});

test('Missing production configuration fails closed', () => {
  withCredentials(() => {
    delete process.env.SHARED_ACCOUNT_EUCHRE_SECRET;
    rejects(staging, 'euchre', 'authorization_unconfigured');
  });
});
