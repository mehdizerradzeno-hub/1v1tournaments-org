export const GOOGLE_REPORTING_STORE =
  'founder-google-reporting';

export const GOOGLE_REPORTING_KEY =
  'latest-v1.json';

export const REPORTING_SITES = Object.freeze([
  'spades',
  'euchre',
  'tournaments',
]);

const DAY_MS = 86400000;

const GA4_METRICS = [
  'activeUsers',
  'newUsers',
  'sessions',
  'views',
];

const SEARCH_METRICS = [
  'clicks',
  'impressions',
  'ctr',
  'position',
];

function invalid() {
  throw new Error('Invalid Google reporting snapshot.');
}

function exactKeys(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) invalid();

  const actual = Object.keys(value);

  if (
    actual.length !== keys.length ||
    keys.some(key =>
      !Object.prototype.hasOwnProperty.call(value, key)
    )
  ) invalid();
}

function count(value) {
  if (
    !Number.isSafeInteger(value) ||
    value < 0
  ) invalid();

  return value;
}

function numeric(value, maximum = Infinity) {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > maximum
  ) invalid();

  return value;
}

function dateValue(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) invalid();

  const timestamp = Date.parse(
    `${value}T00:00:00Z`
  );

  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10)
      !== value
  ) invalid();

  return timestamp;
}

function validateClock(now) {
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime())
  ) invalid();

  return now.getTime();
}

export function reportingPeriod(now = new Date()) {
  const timestamp = validateClock(now);

  const utcToday = Math.floor(
    timestamp / DAY_MS
  ) * DAY_MS;

  const end = utcToday - 3 * DAY_MS;

  const start = end - 29 * DAY_MS;

  return {
    startDate: new Date(start).toISOString().slice(0, 10),
    endDate: new Date(end).toISOString().slice(0, 10),
  };
}

function validatePeriod(snapshot, now) {
  const expected = reportingPeriod(now);

  const start = dateValue(snapshot.startDate);
  const end = dateValue(snapshot.endDate);

  const expectedEnd = dateValue(expected.endDate);

  if (
    end - start !== 29 * DAY_MS ||
    end > expectedEnd ||
    expectedEnd - end > DAY_MS
  ) invalid();
}

function validateGa4Metrics(row, daily = false) {
  exactKeys(
    row,
    daily ? ['date', ...GA4_METRICS] : GA4_METRICS
  );

  const result = {};

  for (const metric of GA4_METRICS) {
    result[metric] = count(row[metric]);
  }

  return daily
    ? { date: row.date, ...result }
    : result;
}

function validateSearchMetrics(row, daily = false) {
  exactKeys(
    row,
    daily ? ['date', ...SEARCH_METRICS] : SEARCH_METRICS
  );

  const result = {
    clicks: count(row.clicks),
    impressions: count(row.impressions),
    ctr: numeric(row.ctr, 1),
    position: numeric(row.position),
  };

  if (
    result.clicks > result.impressions ||
    (
      result.impressions === 0 &&
      (
        result.clicks !== 0 ||
        result.ctr !== 0
      )
    )
  ) invalid();

  return daily
    ? { date: row.date, ...result }
    : result;
}

function validateDaily(
  rows,
  startDate,
  endDate,
  validator
) {
  if (
    !Array.isArray(rows) ||
    rows.length > 30
  ) invalid();

  const seen = new Set();

  return rows.map(row => {
    if (!row || typeof row !== 'object') invalid();

    dateValue(row.date);

    if (
      row.date < startDate ||
      row.date > endDate ||
      seen.has(row.date)
    ) invalid();

    seen.add(row.date);

    return validator(row, true);
  }).sort((a, b) => a.date.localeCompare(b.date));
}

function validateGa4(report, startDate, endDate) {
  exactKeys(report, [
    'timezone',
    'limited',
    'totals',
    'daily',
  ]);

  if (
    typeof report.timezone !== 'string' ||
    report.timezone.length > 64 ||
    typeof report.limited !== 'boolean'
  ) invalid();

  try {
    new Intl.DateTimeFormat('en-US', {
      timeZone: report.timezone,
    });
  } catch {
    invalid();
  }

  return {
    timezone: report.timezone,
    limited: report.limited,

    totals: report.totals === null
      ? null
      : validateGa4Metrics(report.totals),

    daily: validateDaily(
      report.daily,
      startDate,
      endDate,
      validateGa4Metrics
    ),
  };
}

function validateSearch(report, startDate, endDate) {
  exactKeys(report, [
    'totals',
    'daily',
  ]);

  return {
    totals: report.totals === null
      ? null
      : validateSearchMetrics(report.totals),

    daily: validateDaily(
      report.daily,
      startDate,
      endDate,
      validateSearchMetrics
    ),
  };
}

export function validateGoogleReportingSnapshot(
  snapshot,
  now = new Date()
) {
  exactKeys(snapshot, [
    'version',
    'startDate',
    'endDate',
    'sites',
  ]);

  if (snapshot.version !== 1) invalid();

  validatePeriod(snapshot, now);

  exactKeys(snapshot.sites, REPORTING_SITES);

  const sites = {};

  for (const site of REPORTING_SITES) {
    const report = snapshot.sites[site];

    exactKeys(report, [
      'ga4',
      'search',
    ]);

    sites[site] = {
      ga4: validateGa4(
        report.ga4,
        snapshot.startDate,
        snapshot.endDate
      ),

      search: validateSearch(
        report.search,
        snapshot.startDate,
        snapshot.endDate
      ),
    };
  }

  return {
    version: 1,
    startDate: snapshot.startDate,
    endDate: snapshot.endDate,
    sites,
  };
}

function validateIdentity(identity) {
  if (!identity) invalid();

  const {
    runNumber,
    runAttempt,
    runId,
    commit,
    tokenDigest,
  } = identity;

  for (const value of [
    runNumber,
    runAttempt,
    runId,
  ]) {
    if (
      !Number.isSafeInteger(value) ||
      value < 1
    ) invalid();
  }

  if (
    typeof commit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    typeof tokenDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(tokenDigest)
  ) invalid();

  return {
    runNumber,
    runAttempt,
    runId,
    commit,
    tokenDigest,
  };
}

function validateStoredRecord(record) {
  exactKeys(record, [
    'version',
    'receivedAt',
    'identity',
    'snapshot',
  ]);

  if (
    record.version !== 1 ||
    typeof record.receivedAt !== 'string'
  ) invalid();

  const receivedAt = new Date(record.receivedAt);

  validateClock(receivedAt);

  if (
    receivedAt.toISOString() !== record.receivedAt
  ) invalid();

  return {
    version: 1,
    receivedAt: record.receivedAt,

    identity: validateIdentity(record.identity),

    snapshot: validateGoogleReportingSnapshot(
      record.snapshot,
      receivedAt
    ),
  };
}

function compareIdentity(previous, next) {
  if (
    previous.tokenDigest === next.tokenDigest
  ) return 'replay';

  if (
    previous.runNumber === next.runNumber &&
    previous.runId !== next.runId
  ) return 'conflict';

  if (
    previous.runId === next.runId &&
    previous.runNumber !== next.runNumber
  ) return 'conflict';

  if (
    next.runNumber < previous.runNumber
  ) return 'stale';

  if (
    next.runNumber === previous.runNumber &&
    next.runAttempt <= previous.runAttempt
  ) return 'replay';

  return 'new';
}

export async function saveGoogleReportingSnapshot({
  store,
  identity,
  snapshot,
  now = new Date(),
}) {
  validateClock(now);

  const record = {
    version: 1,
    receivedAt: now.toISOString(),
    identity: validateIdentity(identity),
    snapshot: validateGoogleReportingSnapshot(
      snapshot,
      now
    ),
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await store.getWithMetadata(
      GOOGLE_REPORTING_KEY,
      {
        type: 'json',
        consistency: 'strong',
      }
    );

    if (current !== null) {
      if (
        !current ||
        !current.data ||
        typeof current.etag !== 'string' ||
        !current.etag
      ) invalid();

      const previous = validateStoredRecord(
        current.data
      );

      const ordering = compareIdentity(
        previous.identity,
        record.identity
      );

      if (ordering !== 'new') {
        return { status: ordering };
      }

      if (
        record.snapshot.endDate <
        previous.snapshot.endDate
      ) {
        return { status: 'stale' };
      }
    }

    const result = await store.setJSON(
      GOOGLE_REPORTING_KEY,
      record,
      current
        ? { onlyIfMatch: current.etag }
        : { onlyIfNew: true }
    );

    if (result?.modified === true) {
      return { status: 'accepted' };
    }

    if (result?.modified !== false) {
      throw new Error(
        'Reporting storage response unavailable.'
      );
    }
  }

  throw new Error(
    'Reporting snapshot update unavailable.'
  );
}

export async function readGoogleReportingSnapshot({
  store,
  now = new Date(),
}) {
  const timestamp = validateClock(now);

  const current = await store.get(
    GOOGLE_REPORTING_KEY,
    {
      type: 'json',
      consistency: 'strong',
    }
  );

  if (current === null) {
    return { status: 'missing', report: null };
  }

  const record = validateStoredRecord(current);

  const age = timestamp -
    Date.parse(record.receivedAt);

  if (age < -30000) invalid();

  return {
    status: age > 48 * 60 * 60 * 1000
      ? 'stale'
      : 'ready',

    receivedAt: record.receivedAt,

    report: record.snapshot,
  };
}
