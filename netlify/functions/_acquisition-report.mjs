import {
  ACQUISITION_SOURCES,
} from '../../src/lib/acquisitionAnalytics.js';

const SOURCES = new Set(ACQUISITION_SOURCES);

function validDate(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(value + 'T00:00:00.000Z');

  return Number.isFinite(date.getTime())
    && date.toISOString().slice(0, 10) === value;
}

export function summarizeAcquisition(
  records = [],
  { startDate, endDate } = {}
) {
  if (
    !validDate(startDate) ||
    !validDate(endDate) ||
    startDate > endDate
  ) {
    throw new Error('Invalid acquisition reporting period.');
  }

  const visitors = new Map();

  for (const record of records) {
    if (
      !record ||
      record.consent !== 'granted' ||
      record.internal !== false ||
      record.deleted === true ||
      typeof record.visitorKey !== 'string' ||
      !/^[a-f0-9]{64}$/.test(record.visitorKey) ||
      !validDate(record.firstSeen) ||
      !validDate(record.visitDate) ||
      record.firstSeen > record.visitDate
    ) continue;

    const source = SOURCES.has(record.source)
      ? record.source
      : 'direct_unknown';

    const current = visitors.get(record.visitorKey) || {
      firstSeen: record.firstSeen,
      source,
      dates: new Set(),
    };

    if (record.firstSeen < current.firstSeen) {
      current.firstSeen = record.firstSeen;
      current.source = source;
    } else if (record.firstSeen === current.firstSeen) {
      if (source !== current.source) {
        current.source = 'direct_unknown';
      }
    }

    if (
      record.visitDate >= startDate &&
      record.visitDate <= endDate
    ) {
      current.dates.add(record.visitDate);
    }

    visitors.set(record.visitorKey, current);
  }

  const totals = {
    uniqueBrowsers: 0,
    newBrowsers: 0,
    returningBrowsers: 0,
    repeatVisitBrowsers: 0,
  };

  const sources = new Map();
  const daily = new Map();

  for (const visitor of visitors.values()) {
    if (!visitor.dates.size) continue;

    totals.uniqueBrowsers++;

    if (visitor.firstSeen >= startDate) {
      totals.newBrowsers++;
    } else {
      totals.returningBrowsers++;
    }

    if (visitor.dates.size > 1) {
      totals.repeatVisitBrowsers++;
    }

    sources.set(
      visitor.source,
      (sources.get(visitor.source) || 0) + 1
    );

    for (const date of visitor.dates) {
      daily.set(date, (daily.get(date) || 0) + 1);
    }
  }

  return {
    period: { startDate, endDate },
    totals,
    sources: [...sources.entries()]
      .map(([source, uniqueBrowsers]) => ({
        source,
        uniqueBrowsers,
      }))
      .sort((a, b) =>
        b.uniqueBrowsers - a.uniqueBrowsers ||
        a.source.localeCompare(b.source)
      ),
    daily: [...daily.entries()]
      .map(([date, uniqueBrowsers]) => ({
        date,
        uniqueBrowsers,
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}
