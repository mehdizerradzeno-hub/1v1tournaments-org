import { summarizeAcquisition } from './_acquisition-report.mjs';

import {
  ACQUISITION_RETENTION_MS,
} from './_acquisition-store.mjs';

const MAX_VISITORS = 5000;
const READ_BATCH_SIZE = 16;

export async function readAcquisitionReport({
  store,
  days = 30,
  now = new Date(),
} = {}) {
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 90
  ) {
    throw new Error('Invalid acquisition reporting period.');
  }

  const timestamp = now.getTime();
  const endDate = now.toISOString().slice(0, 10);

  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - days + 1);

  const startDate = start.toISOString().slice(0, 10);

  const seen = new Set();
  const records = [];

  async function inspect(key) {
    const loaded = await store.getWithMetadata(key, {
      type: 'json',
      consistency: 'strong',
    });

    if (!loaded?.data) {
      throw new Error('Acquisition inventory incomplete.');
    }

    const record = loaded.data;

    if (key !== `visitor/${record.visitorKey}.json`) {
      throw new Error('Acquisition identity mismatch.');
    }

    if (!Number.isFinite(record.expiresAt)) {
      throw new Error('Invalid acquisition expiration.');
    }

    if (
      record.status === 'withdrawn' ||
      record.expiresAt <= timestamp
    ) return [];

    if (record.status === 'pending') {
      if (
        record.consent !== 'granted' ||
        record.internal !== false ||
        !Number.isSafeInteger(record.createdAt) ||
        record.createdAt < 0 ||
        record.createdAt > timestamp ||
        record.expiresAt - record.createdAt !==
          ACQUISITION_RETENTION_MS ||
        !Array.isArray(record.visitDates) ||
        record.visitDates.length !== 0 ||
        record.firstSeen !== undefined
      ) {
        throw new Error('Invalid pending acquisition record.');
      }

      return [];
    }

    if (
      record.status !== 'active' ||
      record.consent !== 'granted' ||
      record.internal !== false ||
      !Number.isFinite(record.createdAt) ||
      record.createdAt > timestamp ||
      record.expiresAt >
        record.createdAt + ACQUISITION_RETENTION_MS ||
      !Array.isArray(record.visitDates) ||
      record.visitDates.length > 91
    ) {
      throw new Error('Invalid acquisition record.');
    }

    function validDate(date) {
      if (
        typeof date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date)
      ) return false;

      const parsed = new Date(date + 'T00:00:00Z');

      return Number.isFinite(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === date;
    }

    if (
      !validDate(record.firstSeen) ||
      record.firstSeen < new Date(record.createdAt)
        .toISOString().slice(0, 10) ||
      record.firstSeen > endDate ||
      record.firstSeen > new Date(record.expiresAt)
        .toISOString().slice(0, 10) ||
      !record.visitDates.includes(record.firstSeen) ||
      record.visitDates.some(date =>
        !validDate(date) ||
        date < record.firstSeen ||
        date > endDate
      )
    ) {
      throw new Error('Invalid acquisition date inventory.');
    }

    return record.visitDates.map(visitDate => ({
      visitorKey: record.visitorKey,
      consent: 'granted',
      internal: false,
      firstSeen: record.firstSeen,
      source: record.source,
      visitDate,
    }));
  }

  const pages = store.list({
    prefix: 'visitor/',
    paginate: true,
  });

  for await (const page of pages) {
    if (!Array.isArray(page?.blobs)) {
      throw new Error('Invalid acquisition inventory page.');
    }

    const keys = [];

    for (const blob of page.blobs) {
      const key = blob?.key;

      if (
        typeof key !== 'string' ||
        !/^visitor\/[a-f0-9]{64}\.json$/.test(key)
      ) {
        throw new Error('Invalid acquisition inventory key.');
      }

      if (seen.has(key)) continue;

      seen.add(key);
      keys.push(key);

      if (seen.size > MAX_VISITORS) {
        throw new Error('Acquisition inventory limit exceeded.');
      }
    }

    for (
      let offset = 0;
      offset < keys.length;
      offset += READ_BATCH_SIZE
    ) {
      const batch = await Promise.all(
        keys.slice(offset, offset + READ_BATCH_SIZE)
          .map(inspect)
      );

      for (const rows of batch) {
        records.push(...rows);
      }
    }
  }

  return summarizeAcquisition(records, {
    startDate,
    endDate,
  });
}
