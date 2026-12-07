import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cleanupExpiredAcquisition,
  CLEANUP_GRACE_MS,
} from '../netlify/functions/_acquisition-cleanup.mjs';

const now = new Date('2026-12-06T12:00:00Z');

function record(id, overrides = {}) {
  return {
    visitorKey: id.repeat(64),
    status: 'active',
    expiresAt: now.getTime() - CLEANUP_GRACE_MS - 1,
    ...overrides,
  };
}

function fixture(rows = []) {
  const records = new Map(rows.map(row => [
    `visitor/${row.visitorKey}.json`,
    row,
  ]));

  const deleted = [];

  const store = {
    async *list(options) {
      assert.equal(options.prefix, 'visitor/');
      assert.equal(options.paginate, true);

      for (const key of [...records.keys()]) {
        yield { blobs: [{ key }] };
      }
    },

    async getWithMetadata(key, options) {
      assert.equal(options.consistency, 'strong');

      return records.has(key)
        ? { data: records.get(key), etag: 'test' }
        : null;
    },

    async delete(key) {
      deleted.push(key);
      records.delete(key);
    },
  };

  return {
    store,
    records,
    deleted,
    options: { store, now },
  };
}

test('expired visitor records are physically removed', async () => {
  const f = fixture([record('a'), record('b')]);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.deleted, 2);
  assert.equal(result.complete, true);
  assert.equal(f.records.size, 0);
});

test('unexpired visitors are retained', async () => {
  const f = fixture([
    record('a', {
      expiresAt: now.getTime() + 86400000,
    }),
  ]);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.deleted, 0);
  assert.equal(result.retained, 1);
  assert.equal(f.records.size, 1);
});

test('recently expired records remain during cleanup grace', async () => {
  const f = fixture([
    record('a', {
      expiresAt: now.getTime() - 1000,
    }),
  ]);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.deleted, 0);
  assert.equal(result.retained, 1);
});

test('withdrawal markers remain until expiration', async () => {
  const f = fixture([
    record('a', {
      status: 'withdrawn',
      expiresAt: now.getTime() + 86400000,
    }),
  ]);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.deleted, 0);
  assert.equal(f.records.size, 1);
});

test('expired withdrawal markers are removed', async () => {
  const f = fixture([
    record('a', { status: 'withdrawn' }),
  ]);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.deleted, 1);
  assert.equal(f.records.size, 0);
});

test('cleanup deletion batches are bounded', async () => {
  const f = fixture([
    record('a'),
    record('b'),
    record('c'),
  ]);

  const result = await cleanupExpiredAcquisition({
    ...f.options,
    maxDeletions: 2,
  });

  assert.equal(result.deleted, 2);
  assert.equal(result.complete, false);
  assert.equal(f.records.size, 1);
});

test('cleanup scan batches are bounded', async () => {
  const f = fixture([
    record('a'),
    record('b'),
  ]);

  const result = await cleanupExpiredAcquisition({
    ...f.options,
    maxScanned: 1,
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.complete, false);
});

test('invalid records are retained for investigation', async () => {
  const f = fixture([
    record('a', { expiresAt: 'invalid' }),
  ]);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.invalid, 1);
  assert.equal(result.deleted, 0);
});

test('unrelated storage keys are never deleted', async () => {
  const f = fixture([]);

  f.store.list = async function* () {
    yield {
      blobs: [
        { key: 'day/2026-12-06.json' },
        { key: 'account/private.json' },
      ],
    };
  };

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.invalid, 2);
  assert.equal(f.deleted.length, 0);
});

test('storage deletion failures propagate', async () => {
  const f = fixture([record('a')]);

  f.store.delete = async () => {
    throw new Error('Synthetic cleanup failure');
  };

  await assert.rejects(
    cleanupExpiredAcquisition(f.options),
    /Synthetic cleanup failure/
  );
});

test('repeated cleanup safely handles empty storage', async () => {
  const f = fixture([record('a')]);

  await cleanupExpiredAcquisition(f.options);

  const result = await cleanupExpiredAcquisition(f.options);

  assert.equal(result.deleted, 0);
  assert.equal(result.complete, true);
});
