import assert from 'node:assert/strict';
import test from 'node:test';

import {
  readAcquisitionReport,
} from '../netlify/functions/_acquisition-reader.mjs';

import {
  ACQUISITION_RETENTION_MS,
} from '../netlify/functions/_acquisition-store.mjs';

const now = new Date('2026-12-06T12:00:00Z');

function record(id = 'a', overrides = {}) {
  const createdAt = Date.parse('2026-12-01T12:00:00Z');

  return {
    version: 1,
    visitorKey: id.repeat(64),
    status: 'active',
    consent: 'granted',
    internal: false,
    source: 'linkedin',
    firstSeen: '2026-12-01',
    createdAt,
    expiresAt: createdAt + ACQUISITION_RETENTION_MS,
    visitDates: ['2026-12-01', '2026-12-06'],
    ...overrides,
  };
}

function fixture(rows) {
  const records = new Map(rows.map(row => [
    `visitor/${row.visitorKey}.json`,
    row,
  ]));

  const reads = [];

  const store = {
    async *list(options) {
      assert.equal(options.prefix, 'visitor/');
      assert.equal(options.paginate, true);

      for (const key of records.keys()) {
        yield { blobs: [{ key }] };
      }
    },

    async getWithMetadata(key, options) {
      assert.equal(options.consistency, 'strong');

      reads.push(key);

      return records.has(key)
        ? { data: records.get(key), etag: 'test' }
        : null;
    },
  };

  return {
    store,
    records,
    reads,
    options: { store, now, days: 30 },
  };
}

test('report reads every inventory page', async () => {
  const f = fixture([
    record('a'),
    record('b'),
    record('c'),
  ]);

  const report = await readAcquisitionReport(f.options);

  assert.equal(report.totals.uniqueBrowsers, 3);
  assert.equal(f.reads.length, 3);
});

test('multiple visit dates count one browser', async () => {
  const f = fixture([record()]);

  const report = await readAcquisitionReport(f.options);

  assert.equal(report.totals.uniqueBrowsers, 1);
  assert.equal(report.totals.repeatVisitBrowsers, 1);
});

test('withdrawn and expired identities are excluded', async () => {
  const f = fixture([
    record('a', { status: 'withdrawn' }),
    record('b', { expiresAt: now.getTime() }),
    record('c'),
  ]);

  const report = await readAcquisitionReport(f.options);

  assert.equal(report.totals.uniqueBrowsers, 1);
});

test('duplicate inventory keys are only read once', async () => {
  const f = fixture([record()]);

  const key = [...f.records.keys()][0];

  f.store.list = async function* () {
    yield { blobs: [{ key }] };
    yield { blobs: [{ key }] };
  };

  const report = await readAcquisitionReport(f.options);

  assert.equal(report.totals.uniqueBrowsers, 1);
  assert.equal(f.reads.length, 1);
});

test('missing records fail instead of producing partial counts', async () => {
  const f = fixture([record()]);

  f.store.getWithMetadata = async () => null;

  await assert.rejects(
    readAcquisitionReport(f.options),
    /inventory incomplete/
  );
});

test('storage errors propagate without fabricating zero counts', async () => {
  const f = fixture([record()]);

  f.store.getWithMetadata = async () => {
    throw new Error('Synthetic storage failure');
  };

  await assert.rejects(
    readAcquisitionReport(f.options),
    /Synthetic storage failure/
  );
});

test('malformed visitor date inventories fail closed', async () => {
  const f = fixture([
    record('a', {
      visitDates: ['2026-12-01', '2026-02-30'],
    }),
  ]);

  await assert.rejects(
    readAcquisitionReport(f.options),
    /date inventory/
  );
});

test('healthy empty storage returns zero counts', async () => {
  const f = fixture([]);

  const report = await readAcquisitionReport(f.options);

  assert.equal(report.totals.uniqueBrowsers, 0);
});

test('rolling reporting periods use correct boundaries', async () => {
  const f = fixture([record()]);

  const report = await readAcquisitionReport({
    ...f.options,
    days: 7,
  });

  assert.deepEqual(report.period, {
    startDate: '2026-11-30',
    endDate: '2026-12-06',
  });
});

test('private visitor keys are never returned', async () => {
  const f = fixture([record()]);

  const report = await readAcquisitionReport(f.options);

  assert.ok(
    !JSON.stringify(report).includes('a'.repeat(64))
  );
});
