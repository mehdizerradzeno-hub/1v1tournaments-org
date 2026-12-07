const DEFAULT_MAX_DELETIONS = 250;
const DEFAULT_MAX_SCANNED = 5000;

// Allow outstanding requests to finish before deleting
// records whose credentials have already expired.
export const CLEANUP_GRACE_MS = 60 * 60 * 1000;

export async function cleanupExpiredAcquisition({
  store,
  now = new Date(),
  maxDeletions = DEFAULT_MAX_DELETIONS,
  maxScanned = DEFAULT_MAX_SCANNED,
} = {}) {
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime()) ||
    !Number.isInteger(maxDeletions) ||
    maxDeletions < 1 ||
    maxDeletions > 1000 ||
    !Number.isInteger(maxScanned) ||
    maxScanned < 1 ||
    maxScanned > 10000
  ) {
    throw new Error('Invalid acquisition cleanup configuration.');
  }

  const cutoff = now.getTime() - CLEANUP_GRACE_MS;

  const result = {
    scanned: 0,
    deleted: 0,
    retained: 0,
    invalid: 0,
    complete: true,
  };

  const seen = new Set();

  const pages = store.list({
    prefix: 'visitor/',
    paginate: true,
  });

  for await (const page of pages) {
    if (!Array.isArray(page?.blobs)) {
      throw new Error('Invalid acquisition cleanup inventory.');
    }

    for (const blob of page.blobs) {
      const key = blob?.key;

      if (seen.has(key)) continue;

      seen.add(key);

      if (
        result.scanned >= maxScanned ||
        result.deleted >= maxDeletions
      ) {
        result.complete = false;
        return result;
      }

      result.scanned++;

      if (
        typeof key !== 'string' ||
        !/^visitor\/[a-f0-9]{64}\.json$/.test(key)
      ) {
        result.invalid++;
        continue;
      }

      const loaded = await store.getWithMetadata(key, {
        type: 'json',
        consistency: 'strong',
      });

      if (!loaded?.data) {
        result.invalid++;
        continue;
      }

      const record = loaded.data;

      if (
        key !== `visitor/${record.visitorKey}.json` ||
        !Number.isFinite(record.expiresAt) ||
        !['pending', 'active', 'withdrawn'].includes(record.status)
      ) {
        result.invalid++;
        continue;
      }

      if (record.expiresAt > cutoff) {
        result.retained++;
        continue;
      }

      await store.delete(key);
      result.deleted++;
    }
  }

  return result;
}
