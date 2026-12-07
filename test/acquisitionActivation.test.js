import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACQUISITION_RETENTION_MS,
  reserveAcquisitionVisitor,
  recordAcquisitionVisit,
  withdrawAcquisitionVisitor,
} from '../netlify/functions/_acquisition-store.mjs';

function fixture() {
  const records = new Map();
  let version = 0;

  const store = {
    async getWithMetadata(key) {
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

  const visitorKey = 'a'.repeat(64);
  const now = new Date('2026-12-06T12:00:00Z');
  const issuedAt = now.getTime();
  const expiresAt =
    issuedAt + ACQUISITION_RETENTION_MS;

  const shared = {
    visitorKey,
    now,
    retryDelays: Array(20).fill(0),
  };

  function reserve(overrides = {}) {
    return reserveAcquisitionVisitor(store, {
      ...shared,
      source: 'linkedin',
      issuedAt,
      expiresAt,
      ...overrides,
    });
  }

  function activate(overrides = {}) {
    return recordAcquisitionVisit(store, {
      ...shared,
      source: 'google',
      internal: false,
      requireExisting: true,
      credentialExpiresAt: expiresAt,
      ...overrides,
    });
  }

  function withdraw(overrides = {}) {
    return withdrawAcquisitionVisitor(store, {
      ...shared,
      credentialExpiresAt: expiresAt,
      ...overrides,
    });
  }

  return {
    records,
    store,
    now,
    issuedAt,
    expiresAt,
    reserve,
    activate,
    withdraw,

    record() {
      return [...records.values()][0]?.data;
    },
  };
}

test('credential reservation contains no recorded visits', async () => {
  const f = fixture();

  await f.reserve();

  assert.equal(f.record().status, 'pending');
  assert.deepEqual(f.record().visitDates, []);
  assert.equal(f.record().firstSeen, undefined);
});

test('first confirmed visit activates the pending record', async () => {
  const f = fixture();

  await f.reserve();
  await f.activate();

  assert.equal(f.record().status, 'active');
  assert.equal(f.record().firstSeen, '2026-12-06');
  assert.deepEqual(
    f.record().visitDates,
    ['2026-12-06']
  );
});

test('delayed activation preserves original credential expiration', async () => {
  const f = fixture();

  await f.reserve();

  await f.activate({
    now: new Date(f.issuedAt + 86400000),
  });

  assert.equal(f.record().firstSeen, '2026-12-07');
  assert.equal(f.record().createdAt, f.issuedAt);
  assert.equal(f.record().expiresAt, f.expiresAt);
});

test('activation preserves initial acquisition source', async () => {
  const f = fixture();

  await f.reserve();
  await f.activate();

  assert.equal(f.record().source, 'linkedin');
});

test('concurrent activation records only one first visit', async () => {
  const f = fixture();

  await f.reserve();

  await Promise.all(
    Array.from({ length: 10 }, () => f.activate())
  );

  assert.equal(f.records.size, 1);
  assert.equal(f.record().visitDates.length, 1);
});

test('pending records cannot activate with mismatched expiration', async () => {
  const f = fixture();

  await f.reserve();

  await f.activate({
    credentialExpiresAt: f.expiresAt + 1000,
  });

  assert.equal(f.record().status, 'pending');
  assert.equal(f.record().visitDates.length, 0);
});

test('expired pending records cannot activate', async () => {
  const f = fixture();

  await f.reserve();

  await f.activate({
    now: new Date(f.expiresAt),
  });

  assert.equal(f.record().status, 'pending');
});

test('withdrawn pending records cannot activate', async () => {
  const f = fixture();

  await f.reserve();
  await f.withdraw();
  await f.activate();

  assert.equal(f.record().status, 'withdrawn');
  assert.equal(f.record().visitDates, undefined);
  assert.equal(f.record().source, undefined);
});

test('concurrent activation and withdrawal leave no active history', async () => {
  const f = fixture();

  await f.reserve();

  await Promise.all([
    f.activate(),
    f.withdraw(),
  ]);

  assert.equal(f.record().status, 'withdrawn');
  assert.equal(f.record().visitDates, undefined);
});

test('withdrawal preserves the original expiration deadline', async () => {
  const f = fixture();

  await f.reserve();
  await f.activate();

  await f.withdraw({
    now: new Date(f.issuedAt + 86400000),
  });

  assert.equal(f.record().expiresAt, f.expiresAt);
});

test('missing pending records cannot be recreated by activation', async () => {
  const f = fixture();

  await f.activate();

  assert.equal(f.records.size, 0);
});

test('withdrawal before reservation prevents later resurrection', async () => {
  const f = fixture();

  await f.withdraw();
  await f.reserve();
  await f.activate();

  assert.equal(f.record().status, 'withdrawn');
  assert.equal(f.record().expiresAt, f.expiresAt);
});
