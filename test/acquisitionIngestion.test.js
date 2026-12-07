import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACQUISITION_POLICY_VERSION,
} from '../src/lib/acquisitionAnalytics.js';

import {
  acquisitionEnabled,
  normalizeAcquisitionVisit,
  deriveVisitorKey,
  createAcquisitionVisit,
} from '../netlify/functions/_acquisition-ingestion.mjs';

const browserId =
  '12345678-1234-4234-8234-123456789abc';

const secret = 'synthetic-test-secret-'.repeat(3);

function payload(overrides = {}) {
  return {
    action: 'visit',
    consent: 'granted',
    policyVersion: ACQUISITION_POLICY_VERSION,
    browserId,
    source: 'linkedin',
    ...overrides,
  };
}

test('acquisition ingestion is disabled by default', () => {
  assert.equal(acquisitionEnabled({}), false);

  assert.equal(acquisitionEnabled({
    FIRST_PARTY_ACQUISITION_ENABLED: '1',
  }), true);
});

test('explicit consent and current policy are required', () => {
  for (const overrides of [
    { consent: 'denied' },
    { consent: 'undecided' },
    { policyVersion: 'obsolete' },
    { browserId: 'invalid' },
    { action: 'unsupported' },
  ]) {
    assert.equal(
      normalizeAcquisitionVisit(payload(overrides)),
      null
    );
  }
});

test('untrusted client fields are discarded', () => {
  const result = normalizeAcquisitionVisit(payload({
    email: 'private@example.com',
    accountId: 'private-account',
    firstSeen: '1900-01-01',
    internal: false,
    ip: '192.0.2.1',
    referrer: 'https://private.example/path',
  }));

  assert.deepEqual(result, {
    browserId,
    source: 'linkedin',
  });
});

test('unknown sources fall back to a safe category', () => {
  const result = normalizeAcquisitionVisit(payload({
    source: 'private@example.com',
  }));

  assert.equal(result.source, 'direct_unknown');
});

test('visitor keys are deterministic and pseudonymous', () => {
  const first = deriveVisitorKey(browserId, secret);
  const second = deriveVisitorKey(browserId, secret);

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, second);
  assert.notEqual(first, browserId);
});

test('different browser identifiers produce different keys', () => {
  assert.notEqual(
    deriveVisitorKey(browserId, secret),
    deriveVisitorKey(
      '12345678-1234-4234-8234-123456789abd',
      secret
    )
  );
});

test('missing or weak signing configuration fails closed', () => {
  for (const value of ['', undefined, 'short']) {
    assert.throws(() => deriveVisitorKey(browserId, value));
  }
});

test('server visit records contain no raw browser identifiers', () => {
  const record = createAcquisitionVisit({
    normalizedVisit: normalizeAcquisitionVisit(payload()),
    visitorKey: deriveVisitorKey(browserId, secret),
    internal: false,
    now: new Date('2026-12-06T12:00:00Z'),
  });

  assert.equal(record.visitDate, '2026-12-06');
  assert.equal(record.firstSeen, '2026-12-06');
  assert.equal(record.source, 'linkedin');

  assert.ok(!JSON.stringify(record).includes(browserId));
});

test('returning browsers retain authoritative first-seen dates', () => {
  const record = createAcquisitionVisit({
    normalizedVisit: normalizeAcquisitionVisit(payload()),
    visitorKey: deriveVisitorKey(browserId, secret),
    firstSeen: '2026-12-01',
    internal: false,
    now: new Date('2026-12-06T12:00:00Z'),
  });

  assert.equal(record.firstSeen, '2026-12-01');
  assert.equal(record.visitDate, '2026-12-06');
});

test('internal or unresolved classifications fail closed', () => {
  for (const internal of [true, undefined, null]) {
    assert.equal(createAcquisitionVisit({
      normalizedVisit: normalizeAcquisitionVisit(payload()),
      visitorKey: deriveVisitorKey(browserId, secret),
      internal,
    }), null);
  }
});

test('invalid first-seen dates are rejected', () => {
  for (const firstSeen of [
    '2026-02-30',
    '2026-12-07',
    'invalid',
  ]) {
    assert.equal(createAcquisitionVisit({
      normalizedVisit: normalizeAcquisitionVisit(payload()),
      visitorKey: deriveVisitorKey(browserId, secret),
      firstSeen,
      internal: false,
      now: new Date('2026-12-06T12:00:00Z'),
    }), null);
  }
});
