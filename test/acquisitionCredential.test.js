import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  issueAcquisitionCredential,
  verifyAcquisitionCredential,
} from '../netlify/functions/_acquisition-credential.mjs';

import {
  ACQUISITION_RETENTION_MS,
} from '../netlify/functions/_acquisition-store.mjs';

const secret = 'synthetic-credential-test-secret-'.repeat(2);
const now = Date.parse('2026-12-06T12:00:00Z');

const options = { secret, now };

test('server-issued credentials verify successfully', () => {
  const issued = issueAcquisitionCredential(options);

  const claims = verifyAcquisitionCredential(
    issued.credential, options
  );

  assert.ok(claims?.browserId);
  assert.equal(claims.issuedAt, now);
  assert.equal(claims.expiresAt, issued.expiresAt);
});

test('independent credentials have independent identities', () => {
  const first = issueAcquisitionCredential(options);
  const second = issueAcquisitionCredential(options);

  const a = verifyAcquisitionCredential(
    first.credential, options
  );

  const b = verifyAcquisitionCredential(
    second.credential, options
  );

  assert.notEqual(a.browserId, b.browserId);
});

test('credentials expire after the fixed retention window', () => {
  const issued = issueAcquisitionCredential(options);

  assert.equal(
    verifyAcquisitionCredential(issued.credential, {
      secret,
      now: now + ACQUISITION_RETENTION_MS,
    }),
    null
  );
});

test('expired credentials cannot be replayed after storage cleanup', () => {
  const issued = issueAcquisitionCredential(options);

  assert.equal(
    verifyAcquisitionCredential(issued.credential, {
      secret,
      now: now + ACQUISITION_RETENTION_MS + 86400000,
    }),
    null
  );
});

test('tampered signatures are rejected', () => {
  const issued = issueAcquisitionCredential(options);

  assert.equal(
    verifyAcquisitionCredential(
      issued.credential + 'a', options
    ),
    null
  );
});

test('tampered expiration claims are rejected', () => {
  const issued = issueAcquisitionCredential(options);

  const [payload, signature] = issued.credential.split('.');

  const claims = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8')
  );

  claims.expiresAt += ACQUISITION_RETENTION_MS;

  const changed = Buffer.from(
    JSON.stringify(claims)
  ).toString('base64url');

  assert.equal(
    verifyAcquisitionCredential(
      `${changed}.${signature}`, options
    ),
    null
  );
});

test('incorrect signing secrets cannot verify credentials', () => {
  const issued = issueAcquisitionCredential(options);

  assert.equal(
    verifyAcquisitionCredential(issued.credential, {
      ...options,
      secret: 'different-synthetic-secret-'.repeat(2),
    }),
    null
  );
});

test('credentials issued in the future are rejected', () => {
  const issued = issueAcquisitionCredential({
    secret,
    now: now + 86400000,
  });

  assert.equal(
    verifyAcquisitionCredential(
      issued.credential, options
    ),
    null
  );
});

test('malformed credentials are rejected', () => {
  for (const credential of [
    null,
    '',
    'invalid',
    'a'.repeat(2048),
    'abc.def.ghi',
  ]) {
    assert.equal(
      verifyAcquisitionCredential(credential, options),
      null
    );
  }
});

test('missing signing configuration fails closed', () => {
  assert.throws(() => issueAcquisitionCredential({
    secret: '',
    now,
  }));

  assert.throws(() => verifyAcquisitionCredential(
    'invalid',
    { now }
  ));
});
