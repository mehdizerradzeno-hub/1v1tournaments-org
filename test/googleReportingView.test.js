import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  GOOGLE_SITES,
  formatGoogleMetric,
  validateGoogleReportingView,
} from '../src/lib/googleReportingView.js';

function fixture() {
  return {
    ok: true,
    status: 'ready',
    receivedAt: '2026-12-07T12:00:00Z',
    report: {
      version: 1,
      startDate: '2026-11-05',
      endDate: '2026-12-04',
      sites: Object.fromEntries(
        GOOGLE_SITES.map(({ id }) => [
          id,
          {
            ga4: {
              timezone: 'America/New_York',
              limited: false,
              totals: {
                activeUsers: 5,
                newUsers: 3,
                sessions: 7,
                views: 12,
              },
              daily: [],
            },
            search: {
              totals: null,
              daily: [],
            },
          },
        ])
      ),
    },
  };
}

test('formats actual zero without concealing it', () => {
  assert.equal(formatGoogleMetric(0), '0');
});

test('missing or invalid metrics never become zero', () => {
  for (const value of [
    null, undefined, NaN, Infinity, -1, '0',
  ]) {
    assert.equal(formatGoogleMetric(value), '—');
  }
});

test('formats counts and search ratios correctly', () => {
  assert.equal(formatGoogleMetric(1234), '1,234');
  assert.equal(formatGoogleMetric(0.0741, 'percent'), '7.41%');
  assert.equal(formatGoogleMetric(5.098, 'position'), '5.1');
});

test('accepts the three-platform report', () => {
  const report = fixture();

  assert.deepEqual(
    validateGoogleReportingView(report),
    report
  );
});

test('accepts explicitly missing report', () => {
  const response = {
    ok: true,
    status: 'missing',
    receivedAt: null,
    report: null,
  };

  assert.deepEqual(
    validateGoogleReportingView(response),
    response
  );
});

test('accepts stale report without hiding it', () => {
  const report = fixture();
  report.status = 'stale';

  assert.equal(
    validateGoogleReportingView(report).status,
    'stale'
  );
});

test('rejects malformed responses', () => {
  for (const response of [
    null, {}, { ok: false }, { ok: true },
  ]) {
    assert.throws(() =>
      validateGoogleReportingView(response)
    );
  }
});

test('rejects missing platform inventory', () => {
  const report = fixture();
  delete report.report.sites.euchre;

  assert.throws(() =>
    validateGoogleReportingView(report)
  );
});

test('rejects fabricated or invalid numerical values', () => {
  const report = fixture();

  report.report.sites.spades.ga4.totals.views = '5';

  assert.throws(() =>
    validateGoogleReportingView(report)
  );
});

test('rejects malformed daily report', () => {
  const report = fixture();

  report.report.sites.spades.ga4.daily = [
    { date: '2026-12-04' },
  ];

  assert.throws(() =>
    validateGoogleReportingView(report)
  );
});

test('rejects incorrect reporting period', () => {
  const report = fixture();

  report.report.startDate = '2026-11-20';

  assert.throws(() =>
    validateGoogleReportingView(report)
  );
});

test('component retains founder session boundary', () => {
  const screen = readFileSync(
    new URL(
      '../src/screens/AnalyticsAdminScreen.jsx',
      import.meta.url
    ),
    'utf8'
  );

  assert.match(
    screen,
    /!accountState\.loading && canReview && account \? \(\s*<FounderGoogleReporting/
  );

  assert.match(
    screen,
    /<FounderGoogleReporting\s+key=\{`\$\{account\.canonicalAccountId \|\| account\.id\}:\$\{sessionRevision\}`\}/
  );
});

test('component uses private noncacheable request', () => {
  const source = readFileSync(
    new URL(
      '../src/components/FounderGoogleReporting.jsx',
      import.meta.url
    ),
    'utf8'
  );

  assert.match(source, /founder-google-reporting/);
  assert.match(source, /credentials: 'include'/);
  assert.match(source, /cache: 'no-store'/);
  assert.match(source, /redirect: 'error'/);
  assert.match(source, /controller\.abort\(\)/);

  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|analyticsdata\.googleapis/
  );
});
