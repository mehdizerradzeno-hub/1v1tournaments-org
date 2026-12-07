export const ACQUISITION_RATE_STORE =
  'site-acquisition-rate-limits';

export async function reserveAcquisitionIssuance({
  store,
  now = Date.now(),
  limit = 120,
  windowMs = 60000,
  retryDelays = [0, 25, 75, 150, 300, 600],
} = {}) {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(windowMs) ||
    windowMs < 1000
  ) {
    throw new Error('Invalid acquisition rate configuration.');
  }

  const windowId = Math.floor(now / windowMs);
  const key = `issuance/${windowId}.json`;

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil(
      ((windowId + 1) * windowMs - now) / 1000
    )
  );

  for (const delay of retryDelays) {
    if (delay > 0) {
      await new Promise(resolve => setTimeout(resolve, delay));
    }

    const loaded = await store.getWithMetadata(key, {
      type: 'json',
      consistency: 'strong',
    });

    if (loaded && (
      !loaded.etag ||
      !loaded.data ||
      loaded.data.windowId !== windowId ||
      !Number.isSafeInteger(loaded.data.count) ||
      loaded.data.count < 0
    )) {
      throw new Error('Invalid acquisition issuance counter.');
    }

    const count = loaded?.data?.count || 0;

    if (count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    const next = {
      version: 1,
      windowId,
      count: count + 1,
      expiresAt: (windowId + 1) * windowMs,
    };

    const result = await store.setJSON(key, next, {
      ...(loaded
        ? { onlyIfMatch: loaded.etag }
        : { onlyIfNew: true }),
    });

    if (result.modified === true) {
      return {
        allowed: true,
        remaining: limit - next.count,
        retryAfterSeconds,
      };
    }
  }

  throw new Error('Acquisition issuance budget unavailable.');
}
