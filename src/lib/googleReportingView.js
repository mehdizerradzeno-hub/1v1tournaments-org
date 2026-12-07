export const GOOGLE_SITES = Object.freeze([
  { id: 'spades', label: 'Spades' },
  { id: 'euchre', label: 'Euchre' },
  { id: 'tournaments', label: 'Tournaments' },
]);

export function formatGoogleMetric(value, kind = 'count') {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0
  ) return '—';

  if (kind === 'percent') {
    if (value > 1) return '—';
    return `${(value * 100).toFixed(2)}%`;
  }

  if (kind === 'position') {
    return value.toFixed(1);
  }

  if (!Number.isSafeInteger(value)) return '—';

  return value.toLocaleString('en-US');
}

function isObject(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

function isDate(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) return false;

  const timestamp = Date.parse(
    `${value}T00:00:00Z`
  );

  return (
    Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0, 10)
      === value
  );
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isGa4Metrics(value) {
  return isObject(value) && [
    'activeUsers',
    'newUsers',
    'sessions',
    'views',
  ].every(metric => isCount(value[metric]));
}

function isSearchMetrics(value) {
  return (
    isObject(value) &&
    isCount(value.clicks) &&
    isCount(value.impressions) &&
    value.clicks <= value.impressions &&
    typeof value.ctr === 'number' &&
    Number.isFinite(value.ctr) &&
    value.ctr >= 0 &&
    value.ctr <= 1 &&
    typeof value.position === 'number' &&
    Number.isFinite(value.position) &&
    value.position >= 0
  );
}

function validDaily(rows, validate, start, end) {
  if (
    !Array.isArray(rows) ||
    rows.length > 30
  ) return false;

  const seen = new Set();

  for (const row of rows) {
    if (
      !validate(row) ||
      !isDate(row.date) ||
      row.date < start ||
      row.date > end ||
      seen.has(row.date)
    ) return false;

    seen.add(row.date);
  }

  return true;
}

export function validateGoogleReportingView(value) {
  if (!isObject(value) || value.ok !== true) {
    throw new Error('Invalid reporting response.');
  }

  if (value.status === 'missing') {
    if (
      value.report !== null ||
      value.receivedAt !== null
    ) {
      throw new Error('Invalid missing report.');
    }

    return value;
  }

  if (
    !['ready', 'stale'].includes(value.status) ||
    typeof value.receivedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.receivedAt))
  ) throw new Error('Invalid reporting status.');

  const report = value.report;

  if (
    !isObject(report) ||
    report.version !== 1 ||
    !isDate(report.startDate) ||
    !isDate(report.endDate) ||
    Date.parse(report.endDate) -
      Date.parse(report.startDate) !== 29 * 86400000 ||
    !isObject(report.sites)
  ) throw new Error('Invalid reporting period.');

  for (const site of GOOGLE_SITES) {
    const entry = report.sites[site.id];

    if (!isObject(entry)) {
      throw new Error('Missing platform report.');
    }

    const { ga4, search } = entry;

    if (
      !isObject(ga4) ||
      typeof ga4.timezone !== 'string' ||
      !ga4.timezone ||
      typeof ga4.limited !== 'boolean' ||
      (
        ga4.totals !== null &&
        !isGa4Metrics(ga4.totals)
      ) ||
      !validDaily(
        ga4.daily,
        isGa4Metrics,
        report.startDate,
        report.endDate
      )
    ) throw new Error('Invalid GA4 report.');

    if (
      !isObject(search) ||
      (
        search.totals !== null &&
        !isSearchMetrics(search.totals)
      ) ||
      !validDaily(
        search.daily,
        isSearchMetrics,
        report.startDate,
        report.endDate
      )
    ) throw new Error('Invalid Search Console report.');
  }

  return value;
}
