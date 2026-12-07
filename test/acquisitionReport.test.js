import assert from 'node:assert/strict';
import test from 'node:test';

import {
  summarizeAcquisition,
} from '../netlify/functions/_acquisition-report.mjs';

const period = {
  startDate: '2026-12-01',
  endDate: '2026-12-06',
};

function record(overrides = {}) {
  return {
    visitorKey: 'a'.repeat(64),
    consent: 'granted',
    internal: false,
    firstSeen: '2026-12-01',
    visitDate: '2026-12-01',
    source: 'linkedin',
    ...overrides,
  };
}

test('repeated same-day visits count as one browser', () => {
  const report = summarizeAcquisition([
    record(),
    record(),
    record(),
  ], period);

  assert.equal(report.totals.uniqueBrowsers, 1);
  assert.equal(report.daily[0].uniqueBrowsers, 1);
});

test('visitors deduplicate across multiple days', () => {
  const report = summarizeAcquisition([
    record(),
    record({ visitDate: '2026-12-05' }),
  ], period);

  assert.equal(report.totals.uniqueBrowsers, 1);
  assert.equal(report.totals.repeatVisitBrowsers, 1);
  assert.equal(report.daily.length, 2);
});

test('different browsers count independently', () => {
  const report = summarizeAcquisition([
    record(),
    record({ visitorKey: 'b'.repeat(64) }),
  ], period);

  assert.equal(report.totals.uniqueBrowsers, 2);
  assert.equal(report.totals.newBrowsers, 2);
});

test('new and returning browser cohorts remain distinct', () => {
  const report = summarizeAcquisition([
    record(),
    record({
      visitorKey: 'b'.repeat(64),
      firstSeen: '2026-11-20',
    }),
  ], period);

  assert.equal(report.totals.uniqueBrowsers, 2);
  assert.equal(report.totals.newBrowsers, 1);
  assert.equal(report.totals.returningBrowsers, 1);
});

test('internal and nonconsenting records are excluded', () => {
  const report = summarizeAcquisition([
    record({ internal: true }),
    record({ internal: undefined }),
    record({ consent: 'denied' }),
    record({ consent: 'undecided' }),
    record({ deleted: true }),
  ], period);

  assert.equal(report.totals.uniqueBrowsers, 0);
});

test('first-touch attribution counts browsers not visits', () => {
  const report = summarizeAcquisition([
    record(),
    record({ visitDate: '2026-12-03' }),
    record({
      visitorKey: 'b'.repeat(64),
      source: 'reddit',
    }),
  ], period);

  assert.deepEqual(report.sources, [
    { source: 'linkedin', uniqueBrowsers: 1 },
    { source: 'reddit', uniqueBrowsers: 1 },
  ]);
});

test('unknown source values are not exposed', () => {
  const report = summarizeAcquisition([
    record({ source: 'private@example.com' }),
  ], period);

  assert.equal(report.sources[0].source, 'direct_unknown');
  assert.doesNotMatch(
    JSON.stringify(report),
    /private@example.com/
  );
});

test('visitor identifiers never appear in aggregate reports', () => {
  const report = summarizeAcquisition([record()], period);

  assert.doesNotMatch(
    JSON.stringify(report),
    new RegExp('a'.repeat(64))
  );
});

test('out-of-window visits are excluded', () => {
  const report = summarizeAcquisition([
    record({ visitDate: '2026-12-07' }),
  ], period);

  assert.equal(report.totals.uniqueBrowsers, 0);
});

test('invalid periods are rejected', () => {
  assert.throws(() => summarizeAcquisition([], {
    startDate: '2026-12-07',
    endDate: '2026-12-01',
  }));

  assert.throws(() => summarizeAcquisition([], {
    startDate: '2026-02-30',
    endDate: '2026-12-01',
  }));
});

test('healthy empty records return real zero counts', () => {
  const report = summarizeAcquisition([], period);

  assert.deepEqual(report.totals, {
    uniqueBrowsers: 0,
    newBrowsers: 0,
    returningBrowsers: 0,
    repeatVisitBrowsers: 0,
  });
});
