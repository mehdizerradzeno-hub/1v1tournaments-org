import assert from 'node:assert/strict';
import test from 'node:test';

import {
  reserveAcquisitionIssuance,
} from '../netlify/functions/_acquisition-rate-limit.mjs';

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
      ) {
        return { modified: false };
      }

      records.set(key, {
        data: structuredClone(data),
        etag: String(++version),
      });

      return { modified: true };
    },
  };

  return {
    store,
    records,
    options: {
      store,
      now: Date.parse('2026-12-06T12:00:00Z'),
      limit: 3,
      windowMs: 60000,
      retryDelays: Array(20).fill(0),
    },
  };
}

test('first issuance reserves one budget unit', async () => {
  const f = fixture();

  const result = await reserveAcquisitionIssuance(
    f.options
  );

  assert.equal(result.allowed, true);
  assert.equal(result.remaining, 2);
});

test('issuance cannot exceed the global window budget', async () => {
  const f = fixture();

  for (let i = 0; i < 3; i++) {
    const result = await reserveAcquisitionIssuance(
      f.options
    );

    assert.equal(result.allowed, true);
  }

  const blocked = await reserveAcquisitionIssuance(
    f.options
  );

  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
});

test('concurrent requests cannot exceed the issuance budget', async () => {
  const f = fixture();

  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      reserveAcquisitionIssuance(f.options)
    )
  );

  assert.equal(
    results.filter(result => result.allowed).length,
    3
  );

  assert.equal(
    results.filter(result => !result.allowed).length,
    7
  );
});

test('new windows receive an independent issuance budget', async () => {
  const f = fixture();

  await reserveAcquisitionIssuance({
    ...f.options,
    limit: 1,
  });

  const result = await reserveAcquisitionIssuance({
    ...f.options,
    limit: 1,
    now: f.options.now + 60000,
  });

  assert.equal(result.allowed, true);
});

test('issuance counters contain no personal identifiers', async () => {
  const f = fixture();

  await reserveAcquisitionIssuance({
    ...f.options,
    ip: '192.0.2.1',
    browserId: 'synthetic-browser',
    accountId: 'synthetic-account',
  });

  const entry = [...f.records.entries()][0];

  assert.deepEqual(
    Object.keys(entry[1].data).sort(),
    ['count', 'expiresAt', 'version', 'windowId']
  );

  const serialized = JSON.stringify(entry);

  for (const value of [
    '192.0.2.1',
    'synthetic-browser',
    'synthetic-account',
  ]) {
    assert.ok(!serialized.includes(value));
  }
});

test('retry guidance reflects the remaining window', async () => {
  const f = fixture();

  const result = await reserveAcquisitionIssuance({
    ...f.options,
    now: f.options.now + 45000,
  });

  assert.equal(result.retryAfterSeconds, 15);
});

test('storage failures prevent issuance', async () => {
  const f = fixture();

  f.store.setJSON = async () => ({
    modified: false,
  });

  await assert.rejects(
    reserveAcquisitionIssuance(f.options),
    /budget unavailable/
  );
});

test('malformed stored counters fail closed', async () => {
  const f = fixture();

  f.store.getWithMetadata = async () => ({
    etag: 'test',
    data: {
      windowId: Math.floor(f.options.now / 60000),
      count: -1,
    },
  });

  await assert.rejects(
    reserveAcquisitionIssuance(f.options),
    /Invalid acquisition issuance counter/
  );
});

test('invalid rate configurations are rejected', async () => {
  const f = fixture();

  await assert.rejects(
    reserveAcquisitionIssuance({
      ...f.options,
      limit: 0,
    }),
    /Invalid acquisition rate configuration/
  );
});
