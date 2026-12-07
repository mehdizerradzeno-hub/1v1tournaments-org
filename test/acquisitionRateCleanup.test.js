import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cleanupExpiredIssuanceCounters,
  RATE_CLEANUP_GRACE_MS,
} from '../netlify/functions/_acquisition-rate-cleanup.mjs';

function fixture() {
  const records = new Map();

  const now =
    new Date('2026-12-06T12:00:00Z');

  const store = {
    async *list(options) {
      assert.equal(options.prefix, 'issuance/');
      assert.equal(options.paginate, true);

      yield {
        blobs: [...records.keys()]
          .filter(key =>
            key.startsWith(options.prefix)
          )
          .map(key => ({ key })),
      };
    },

    async getWithMetadata(key, options) {
      assert.equal(
        options.consistency,
        'strong'
      );

      return records.has(key)
        ? { data: records.get(key) }
        : null;
    },

    async delete(key) {
      records.delete(key);
    },
  };

  function add(ageMs, overrides = {}) {
    const windowId = Math.floor(
      (now.getTime() - ageMs) / 60000
    );

    const key =
      `issuance/${windowId}.json`;

    records.set(key, {
      version: 1,
      windowId,
      count: 5,
      expiresAt: (windowId + 1) * 60000,
      ...overrides,
    });

    return key;
  }

  function cleanup(overrides = {}) {
    return cleanupExpiredIssuanceCounters({
      store,
      now,
      ...overrides,
    });
  }

  return {
    records,
    store,
    now,
    add,
    cleanup,
  };
}

test('expired issuance counters are physically removed', async () => {
  const f = fixture();

  f.add(RATE_CLEANUP_GRACE_MS + 120000);

  const result = await f.cleanup();

  assert.equal(result.deleted, 1);
  assert.equal(result.invalid, 0);
  assert.equal(f.records.size, 0);
});

test('current issuance windows are never removed', async () => {
  const f = fixture();

  const key = f.add(0);

  const result = await f.cleanup();

  assert.equal(result.deleted, 0);
  assert.equal(result.retained, 1);
  assert.ok(f.records.has(key));
});

test('recently expired counters respect the grace period', async () => {
  const f = fixture();

  f.add(120000);

  const result = await f.cleanup();

  assert.equal(result.deleted, 0);
  assert.equal(result.retained, 1);
});

test('invalid counter expiration prevents deletion', async () => {
  const f = fixture();

  f.add(RATE_CLEANUP_GRACE_MS + 120000, {
    expiresAt: 1,
  });

  const result = await f.cleanup();

  assert.equal(result.invalid, 1);
  assert.equal(result.deleted, 0);
  assert.equal(f.records.size, 1);
});

test('invalid counter identity prevents deletion', async () => {
  const f = fixture();

  f.add(RATE_CLEANUP_GRACE_MS + 120000, {
    windowId: 1,
  });

  const result = await f.cleanup();

  assert.equal(result.invalid, 1);
  assert.equal(result.deleted, 0);
});

test('unrelated storage namespaces are untouched', async () => {
  const f = fixture();

  f.records.set('unrelated.json', {
    expiresAt: 1,
  });

  const result = await f.cleanup();

  assert.equal(result.deleted, 0);
  assert.ok(
    f.records.has('unrelated.json')
  );
});

test('issuance counter deletion batches are bounded', async () => {
  const f = fixture();

  for (let i = 1; i <= 5; i++) {
    f.add(
      RATE_CLEANUP_GRACE_MS +
      i * 120000
    );
  }

  const result = await f.cleanup({
    maxDeletions: 2,
  });

  assert.equal(result.deleted, 2);
  assert.equal(result.complete, false);
  assert.equal(f.records.size, 3);
});

test('issuance counter scan batches are bounded', async () => {
  const f = fixture();

  for (let i = 1; i <= 5; i++) {
    f.add(i * 120000);
  }

  const result = await f.cleanup({
    maxScanned: 2,
  });

  assert.equal(result.scanned, 2);
  assert.equal(result.complete, false);
  assert.equal(result.deleted, 0);
});

test('counter deletion failures propagate', async () => {
  const f = fixture();

  f.add(RATE_CLEANUP_GRACE_MS + 120000);

  f.store.delete = async () => {
    throw new Error('Synthetic deletion failure');
  };

  await assert.rejects(
    f.cleanup(),
    /Synthetic deletion failure/
  );
});

test('repeated counter cleanup remains idempotent', async () => {
  const f = fixture();

  f.add(RATE_CLEANUP_GRACE_MS + 120000);

  assert.equal(
    (await f.cleanup()).deleted,
    1
  );

  const repeated = await f.cleanup();

  assert.equal(repeated.deleted, 0);
  assert.equal(repeated.complete, true);
});
