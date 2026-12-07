import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACQUISITION_RETENTION_MS,
  reserveAcquisitionVisitor,
  recordAcquisitionVisit,
  withdrawAcquisitionVisitor,
} from '../netlify/functions/_acquisition-store.mjs';

import {
  readAcquisitionReport,
} from '../netlify/functions/_acquisition-reader.mjs';

import {
  cleanupExpiredAcquisition,
  CLEANUP_GRACE_MS,
} from '../netlify/functions/_acquisition-cleanup.mjs';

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
      ) return { modified: false };

      records.set(key, {
        data: structuredClone(data),
        etag: String(++version),
      });

      return { modified: true };
    },

    async *list() {
      yield {
        blobs: [...records.keys()].map(key => ({
          key,
        })),
      };
    },

    async delete(key) {
      records.delete(key);
    },
  };

  const issuedAt =
    Date.parse('2026-12-06T12:00:00Z');

  const expiresAt =
    issuedAt + ACQUISITION_RETENTION_MS;

  const visitorKey = 'a'.repeat(64);

  const shared = {
    visitorKey,
    now: new Date(issuedAt),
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

  function report(now = new Date(issuedAt)) {
    return readAcquisitionReport({
      store,
      now,
      days: 30,
    });
  }

  function cleanup(now) {
    return cleanupExpiredAcquisition({
      store,
      now,
    });
  }

  return {
    store,
    records,
    issuedAt,
    expiresAt,
    visitorKey,
    reserve,
    activate,
    report,
    cleanup,

    record() {
      return [...records.values()][0]?.data;
    },
  };
}

test('unconfirmed reservations do not count as visitors', async () => {
  const f = fixture();

  await f.reserve();

  const report = await f.report();

  assert.equal(report.totals.uniqueBrowsers, 0);
  assert.equal(report.totals.newBrowsers, 0);
  assert.equal(report.totals.returningBrowsers, 0);
  assert.deepEqual(report.sources, []);
});

test('lost initialization responses cannot inflate visitor totals', async () => {
  const f = fixture();

  for (const character of ['a', 'b', 'c']) {
    await f.reserve({
      visitorKey: character.repeat(64),
    });
  }

  assert.equal(f.records.size, 3);

  const report = await f.report();

  assert.equal(report.totals.uniqueBrowsers, 0);
});

test('confirmed visits count while pending reservations remain excluded', async () => {
  const f = fixture();

  await f.reserve();

  await f.reserve({
    visitorKey: 'b'.repeat(64),
  });

  await f.activate();

  const report = await f.report();

  assert.equal(report.totals.uniqueBrowsers, 1);
  assert.equal(report.totals.newBrowsers, 1);
});

test('delayed activation uses the confirmed visit date', async () => {
  const f = fixture();

  await f.reserve();

  const nextDay =
    new Date(f.issuedAt + 86400000);

  await f.activate({
    now: nextDay,
  });

  const report = await f.report(nextDay);

  assert.equal(report.totals.uniqueBrowsers, 1);
  assert.equal(report.totals.newBrowsers, 1);

  const populatedDays = report.daily.filter(
    row => row.uniqueBrowsers > 0
  );

  assert.equal(populatedDays.length, 1);
  assert.equal(populatedDays[0].date, '2026-12-07');
});

test('malformed pending records fail closed', async () => {
  const f = fixture();

  await f.reserve();

  f.record().visitDates = ['2026-12-06'];

  await assert.rejects(
    f.report(),
    /Invalid pending acquisition record/
  );
});

test('unexpired pending reservations remain available for activation', async () => {
  const f = fixture();

  await f.reserve();

  const result = await f.cleanup(
    new Date(f.issuedAt + 86400000)
  );

  assert.equal(result.retained, 1);
  assert.equal(result.deleted, 0);
  assert.equal(result.invalid, 0);
});

test('expired pending reservations are physically removed', async () => {
  const f = fixture();

  await f.reserve();

  const result = await f.cleanup(
    new Date(f.expiresAt + CLEANUP_GRACE_MS + 1)
  );

  assert.equal(result.deleted, 1);
  assert.equal(result.invalid, 0);
  assert.equal(f.records.size, 0);
});

test('pending reservations respect the cleanup grace period', async () => {
  const f = fixture();

  await f.reserve();

  const result = await f.cleanup(
    new Date(f.expiresAt + 1000)
  );

  assert.equal(result.deleted, 0);
  assert.equal(result.retained, 1);
});

test('withdrawn pending reservations remain excluded from reporting', async () => {
  const f = fixture();

  await f.reserve();

  await withdrawAcquisitionVisitor(f.store, {
    visitorKey: f.visitorKey,
    credentialExpiresAt: f.expiresAt,
    now: new Date(f.issuedAt),
  });

  const report = await f.report();

  assert.equal(report.totals.uniqueBrowsers, 0);
  assert.equal(f.record().status, 'withdrawn');
  assert.equal(f.record().source, undefined);
});
