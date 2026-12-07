import assert from 'node:assert/strict';
import test from 'node:test';

import {
  recordAcquisitionVisit,
  withdrawAcquisitionVisitor,
  ACQUISITION_RETENTION_MS,
} from '../netlify/functions/_acquisition-store.mjs';

function fixture() {
  const records = new Map();
  let version = 0;
  let conflicts = 0;

  const store = {
    async getWithMetadata(key, options) {
      assert.equal(options.consistency, 'strong');

      const current = records.get(key);
      return current ? structuredClone(current) : null;
    },

    async setJSON(key, data, options) {
      const current = records.get(key);

      if (
        (options.onlyIfNew && current) ||
        (options.onlyIfMatch &&
          current?.etag !== options.onlyIfMatch)
      ) {
        conflicts++;
        return { modified: false };
      }

      records.set(key, {
        data: structuredClone(data),
        etag: String(++version),
      });

      return { modified: true };
    },
  };

  const visit = {
    visitorKey: 'a'.repeat(64),
    source: 'linkedin',
    internal: false,
    now: new Date('2026-12-06T12:00:00Z'),
    retryDelays: [0, 0, 0, 0],
  };

  return {
    store,
    records,
    visit,
    conflicts: () => conflicts,
  };
}

test('first visit creates one pseudonymous record', async () => {
  const f = fixture();

  const result = await recordAcquisitionVisit(
    f.store, f.visit
  );

  assert.equal(result.modified, true);
  assert.equal(result.record.firstSeen, '2026-12-06');
  assert.equal(result.record.source, 'linkedin');
  assert.equal(f.records.size, 1);
});

test('same-day visits do not duplicate records or dates', async () => {
  const f = fixture();

  await recordAcquisitionVisit(f.store, f.visit);

  const next = await recordAcquisitionVisit(
    f.store, f.visit
  );

  assert.equal(next.modified, false);
  assert.deepEqual(next.record.visitDates, ['2026-12-06']);
  assert.equal(f.records.size, 1);
});

test('returning visits preserve original attribution', async () => {
  const f = fixture();

  await recordAcquisitionVisit(f.store, f.visit);

  const next = await recordAcquisitionVisit(f.store, {
    ...f.visit,
    source: 'reddit',
    now: new Date('2026-12-07T12:00:00Z'),
  });

  assert.equal(next.record.firstSeen, '2026-12-06');
  assert.equal(next.record.source, 'linkedin');
  assert.deepEqual(next.record.visitDates, [
    '2026-12-06',
    '2026-12-07',
  ]);
});

test('concurrent first visits resolve to one record', async () => {
  const f = fixture();

  await Promise.all([
    recordAcquisitionVisit(f.store, f.visit),
    recordAcquisitionVisit(f.store, f.visit),
  ]);

  assert.equal(f.records.size, 1);
  assert.ok(f.conflicts() >= 1);

  const record = [...f.records.values()][0].data;
  assert.equal(record.visitDates.length, 1);
});

test('concurrent distinct dates are not lost', async () => {
  const f = fixture();

  await recordAcquisitionVisit(f.store, f.visit);

  await Promise.all([
    recordAcquisitionVisit(f.store, {
      ...f.visit,
      now: new Date('2026-12-07T12:00:00Z'),
    }),
    recordAcquisitionVisit(f.store, {
      ...f.visit,
      now: new Date('2026-12-08T12:00:00Z'),
    }),
  ]);

  const record = [...f.records.values()][0].data;

  assert.deepEqual(record.visitDates, [
    '2026-12-06',
    '2026-12-07',
    '2026-12-08',
  ]);
});

test('internal and unresolved visitors cannot create records', async () => {
  const f = fixture();

  for (const internal of [true, null, undefined]) {
    await recordAcquisitionVisit(f.store, {
      ...f.visit,
      internal,
    });
  }

  assert.equal(f.records.size, 0);
});

test('expired identities cannot extend their lifetime', async () => {
  const f = fixture();

  await recordAcquisitionVisit(f.store, f.visit);

  const result = await recordAcquisitionVisit(f.store, {
    ...f.visit,
    now: new Date(
      f.visit.now.getTime() + ACQUISITION_RETENTION_MS
    ),
  });

  assert.equal(result.modified, false);
  assert.equal(result.record.visitDates.length, 1);
});

test('withdrawal removes visit history and attribution', async () => {
  const f = fixture();

  await recordAcquisitionVisit(f.store, f.visit);

  const result = await withdrawAcquisitionVisitor(
    f.store, f.visit
  );

  assert.equal(result.record.status, 'withdrawn');
  assert.equal(result.record.consent, 'denied');
  assert.equal(result.record.visitDates, undefined);
  assert.equal(result.record.source, undefined);
  assert.equal(result.record.firstSeen, undefined);
});

test('late visits cannot resurrect withdrawn history', async () => {
  const f = fixture();

  await withdrawAcquisitionVisitor(f.store, f.visit);

  const result = await recordAcquisitionVisit(
    f.store, f.visit
  );

  assert.equal(result.modified, false);
  assert.equal(result.record.status, 'withdrawn');
});

test('concurrent withdrawal wins over visit writes', async () => {
  const f = fixture();

  await Promise.all([
    recordAcquisitionVisit(f.store, f.visit),
    withdrawAcquisitionVisitor(f.store, f.visit),
  ]);

  const record = [...f.records.values()][0].data;

  assert.equal(record.status, 'withdrawn');
  assert.equal(record.visitDates, undefined);
});

test('storage failures cannot report successful writes', async () => {
  const f = fixture();

  f.store.setJSON = async () => ({ modified: false });

  await assert.rejects(
    recordAcquisitionVisit(f.store, f.visit),
    /update unavailable/
  );
});
