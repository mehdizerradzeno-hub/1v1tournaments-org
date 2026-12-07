import assert from 'node:assert/strict';
import test from 'node:test';

import {
  processAcquisitionAction,
} from '../netlify/functions/_acquisition-service.mjs';

import {
  ACQUISITION_POLICY_VERSION,
} from '../src/lib/acquisitionAnalytics.js';

import {
  ACQUISITION_RETENTION_MS,
} from '../netlify/functions/_acquisition-store.mjs';

function fixture() {
  const records = new Map();
  let version = 0;

  const store = {
    async getWithMetadata(key, options) {
      assert.equal(options.consistency, 'strong');

      return records.has(key)
        ? structuredClone(records.get(key))
        : null;
    },

    async setJSON(key, data, options) {
      const current = records.get(key);

      if (
        (options.onlyIfNew && current) ||
        (options.onlyIfMatch &&
          current?.etag !== options.onlyIfMatch)
      ) return { modified: false };

      records.set(key, {
        data: structuredClone(data),
        etag: String(++version),
      });

      return { modified: true };
    },
  };

  const options = {
    store,
    secret: 'synthetic-service-secret-'.repeat(3),
    internal: false,
    now: new Date('2026-12-06T12:00:00Z'),
  };

  const payload = {
    action: 'initialize',
    consent: 'granted',
    policyVersion: ACQUISITION_POLICY_VERSION,
    source: 'linkedin',
  };

  const initialize = () => processAcquisitionAction({
    ...options,
    payload,
  });

  return {
    records,
    options,
    payload,
    initialize,
  };
}

test('initialization persists a server-issued identity', async () => {
  const f = fixture();
  const result = await f.initialize();

  assert.equal(result.status, 'initialized');
  assert.ok(result.credential);
  assert.equal(f.records.size, 1);

  const record = [...f.records.values()][0].data;

  assert.equal(record.expiresAt, result.expiresAt);
  assert.equal(record.source, 'linkedin');
  assert.equal(record.status, 'pending');
  assert.deepEqual(record.visitDates, []);
});

test('returning credentials retain first-touch attribution', async () => {
  const f = fixture();
  const issued = await f.initialize();

  const activated = await processAcquisitionAction({
    ...f.options,
    payload: {
      ...f.payload,
      action: 'visit',
      credential: issued.credential,
    },
  });

  assert.equal(activated.status, 'recorded');

  const result = await processAcquisitionAction({
    ...f.options,
    now: new Date('2026-12-07T12:00:00Z'),
    payload: {
      ...f.payload,
      action: 'visit',
      credential: issued.credential,
      source: 'reddit',
    },
  });

  assert.equal(result.status, 'recorded');

  const record = [...f.records.values()][0].data;

  assert.equal(record.source, 'linkedin');
  assert.equal(record.expiresAt, issued.expiresAt);
  assert.equal(record.visitDates.length, 2);
});

test('missing consent prevents identity issuance', async () => {
  const f = fixture();

  const result = await processAcquisitionAction({
    ...f.options,
    payload: {
      ...f.payload,
      consent: 'denied',
    },
  });

  assert.equal(result.status, 'excluded');
  assert.equal(f.records.size, 0);
});

test('internal visitors cannot initialize identities', async () => {
  const f = fixture();

  const result = await processAcquisitionAction({
    ...f.options,
    internal: true,
    payload: f.payload,
  });

  assert.equal(result.status, 'excluded');
  assert.equal(f.records.size, 0);
});

test('privacy restrictions prevent identity issuance', async () => {
  const f = fixture();

  const result = await processAcquisitionAction({
    ...f.options,
    privacyRestricted: true,
    payload: f.payload,
  });

  assert.equal(result.status, 'excluded');
  assert.equal(f.records.size, 0);
});

test('withdrawal remains available without granted consent', async () => {
  const f = fixture();
  const issued = await f.initialize();

  const result = await processAcquisitionAction({
    ...f.options,
    internal: true,
    privacyRestricted: true,
    payload: {
      action: 'withdraw',
      consent: 'denied',
      credential: issued.credential,
    },
  });

  assert.equal(result.status, 'withdrawn');

  const record = [...f.records.values()][0].data;

  assert.equal(record.status, 'withdrawn');
  assert.equal(record.visitDates, undefined);
});

test('withdrawn credentials cannot record new visits', async () => {
  const f = fixture();
  const issued = await f.initialize();

  await processAcquisitionAction({
    ...f.options,
    payload: {
      action: 'withdraw',
      credential: issued.credential,
    },
  });

  const result = await processAcquisitionAction({
    ...f.options,
    payload: {
      ...f.payload,
      action: 'visit',
      credential: issued.credential,
    },
  });

  assert.equal(result.status, 'inactive');
});

test('expired credentials fail after storage removal', async () => {
  const f = fixture();
  const issued = await f.initialize();

  f.records.clear();

  const result = await processAcquisitionAction({
    ...f.options,
    now: new Date(
      f.options.now.getTime() +
      ACQUISITION_RETENTION_MS
    ),
    payload: {
      ...f.payload,
      action: 'visit',
      credential: issued.credential,
    },
  });

  assert.equal(result.status, 'invalid_credential');
  assert.equal(f.records.size, 0);
});

test('missing visitor records cannot be recreated by visits', async () => {
  const f = fixture();
  const issued = await f.initialize();

  f.records.clear();

  const result = await processAcquisitionAction({
    ...f.options,
    payload: {
      ...f.payload,
      action: 'visit',
      credential: issued.credential,
    },
  });

  assert.equal(result.status, 'inactive');
  assert.equal(f.records.size, 0);
});

test('unsigned client identifiers cannot record visits', async () => {
  const f = fixture();

  const result = await processAcquisitionAction({
    ...f.options,
    payload: {
      ...f.payload,
      action: 'visit',
      browserId: '12345678-1234-4234-8234-123456789abc',
    },
  });

  assert.equal(result.status, 'invalid_credential');
  assert.equal(f.records.size, 0);
});
