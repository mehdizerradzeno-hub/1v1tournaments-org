export const RATE_CLEANUP_GRACE_MS =
  24 * 60 * 60 * 1000;

export async function cleanupExpiredIssuanceCounters({
  store,
  now = new Date(),
  maxScanned = 5000,
  maxDeletions = 2000,
} = {}) {
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime()) ||
    !Number.isSafeInteger(maxScanned) ||
    maxScanned < 1 ||
    maxScanned > 10000 ||
    !Number.isSafeInteger(maxDeletions) ||
    maxDeletions < 1 ||
    maxDeletions > 5000
  ) {
    throw new Error(
      'Invalid issuance cleanup configuration.'
    );
  }

  const cutoff =
    now.getTime() - RATE_CLEANUP_GRACE_MS;

  const seen = new Set();

  const result = {
    scanned: 0,
    deleted: 0,
    retained: 0,
    invalid: 0,
    complete: true,
  };

  const pages = store.list({
    prefix: 'issuance/',
    paginate: true,
  });

  for await (const page of pages) {
    if (!Array.isArray(page?.blobs)) {
      throw new Error(
        'Invalid issuance counter inventory.'
      );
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

      const match =
        typeof key === 'string'
          ? /^issuance\/(\d+)\.json$/.exec(key)
          : null;

      if (!match) {
        result.invalid++;
        continue;
      }

      const windowId = Number(match[1]);

      const loaded = await store.getWithMetadata(
        key,
        {
          type: 'json',
          consistency: 'strong',
        }
      );

      const record = loaded?.data;

      if (
        !record ||
        record.version !== 1 ||
        !Number.isSafeInteger(windowId) ||
        record.windowId !== windowId ||
        !Number.isSafeInteger(record.count) ||
        record.count < 1 ||
        !Number.isSafeInteger(record.expiresAt) ||
        record.expiresAt !==
          (windowId + 1) * 60000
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
