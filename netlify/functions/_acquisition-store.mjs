import {
  ACQUISITION_SOURCES,
} from '../../src/lib/acquisitionAnalytics.js';

export const ACQUISITION_STORE_NAME =
  'site-acquisition-analytics';

export const ACQUISITION_RETENTION_MS =
  90 * 24 * 60 * 60 * 1000;

const SOURCES = new Set(ACQUISITION_SOURCES);

function storageKey(visitorKey) {
  if (!/^[a-f0-9]{64}$/.test(visitorKey || '')) {
    throw new Error('Invalid visitor storage key.');
  }

  return `visitor/${visitorKey}.json`;
}

function validateClock(now) {
  if (!(now instanceof Date) ||
      !Number.isFinite(now.getTime())) {
    throw new Error('Invalid acquisition clock.');
  }

  return now.getTime();
}

async function atomicUpdate(
  store,
  visitorKey,
  transform,
  retryDelays = [0, 25, 75, 150, 300, 600]
) {
  const key = storageKey(visitorKey);

  for (const delay of retryDelays) {
    if (delay > 0) {
      await new Promise(resolve => setTimeout(resolve, delay));
    }

    const loaded = await store.getWithMetadata(key, {
      type: 'json',
      consistency: 'strong',
    });

    if (loaded && (!loaded.data || !loaded.etag)) {
      throw new Error('Invalid visitor storage response.');
    }

    const current = loaded?.data || null;
    const next = transform(current);

    if (!next) {
      return { modified: false, record: current };
    }

    const result = await store.setJSON(key, next, {
      ...(loaded
        ? { onlyIfMatch: loaded.etag }
        : { onlyIfNew: true }),
    });

    if (result.modified === true) {
      return { modified: true, record: next };
    }
  }

  throw new Error('Acquisition record update unavailable.');
}


export async function reserveAcquisitionVisitor(
  store,
  {
    visitorKey,
    source,
    issuedAt,
    expiresAt,
    now = new Date(),
    retryDelays,
  }
) {
  const timestamp = validateClock(now);

  if (
    !SOURCES.has(source) ||
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(expiresAt) ||
    issuedAt < 0 ||
    issuedAt > timestamp ||
    expiresAt <= timestamp ||
    expiresAt - issuedAt !== ACQUISITION_RETENTION_MS
  ) {
    throw new Error('Invalid pending visitor reservation.');
  }

  return atomicUpdate(store, visitorKey, current => {
    if (current) return null;

    return {
      version: 1,
      visitorKey,
      status: 'pending',
      consent: 'granted',
      internal: false,
      source,
      createdAt: issuedAt,
      expiresAt,
      visitDates: [],
    };
  }, retryDelays);
}

export async function recordAcquisitionVisit(
  store,
  {
    visitorKey,
    source,
    internal,
    now = new Date(),
    retryDelays,
    requireExisting = false,
    credentialExpiresAt,
  }
) {
  const timestamp = validateClock(now);

  if (internal !== false || !SOURCES.has(source)) {
    return { modified: false, record: null };
  }

  const visitDate = now.toISOString().slice(0, 10);

  return atomicUpdate(store, visitorKey, current => {
    if (current) {
      if (current.visitorKey !== visitorKey) {
        throw new Error('Visitor identity mismatch.');
      }

      if (
        !Number.isFinite(current.expiresAt) ||
        current.expiresAt <= timestamp ||
        (
          credentialExpiresAt !== undefined &&
          current.expiresAt !== credentialExpiresAt
        )
      ) return null;

      if (current.status === 'pending') {
        if (
          credentialExpiresAt === undefined ||
          current.consent !== 'granted' ||
          current.internal !== false ||
          !SOURCES.has(current.source) ||
          !Number.isSafeInteger(current.createdAt) ||
          current.createdAt > timestamp ||
          current.expiresAt - current.createdAt !==
            ACQUISITION_RETENTION_MS ||
          !Array.isArray(current.visitDates) ||
          current.visitDates.length !== 0
        ) return null;

        return {
          ...current,
          status: 'active',
          firstSeen: visitDate,
          visitDates: [visitDate],
        };
      }

      if (current.status !== 'active') return null;

      if (!Array.isArray(current.visitDates)) {
        throw new Error('Invalid visitor date inventory.');
      }

      if (current.visitDates.includes(visitDate)) {
        return null;
      }

      const visitDates = [...current.visitDates, visitDate]
        .sort();

      if (visitDates.length > 91) {
        throw new Error('Visitor retention limit exceeded.');
      }

      return {
        ...current,
        visitDates,
      };
    }

    if (requireExisting) return null;

    return {
      version: 1,
      visitorKey,
      status: 'active',
      consent: 'granted',
      internal: false,
      source,
      firstSeen: visitDate,
      createdAt: timestamp,
      expiresAt: timestamp + ACQUISITION_RETENTION_MS,
      visitDates: [visitDate],
    };
  }, retryDelays);
}

export async function withdrawAcquisitionVisitor(
  store,
  {
    visitorKey,
    now = new Date(),
    retryDelays,
    credentialExpiresAt,
  }
) {
  const timestamp = validateClock(now);

  return atomicUpdate(store, visitorKey, current => {
    if (current && current.visitorKey !== visitorKey) {
      throw new Error('Visitor identity mismatch.');
    }

    if (current?.status === 'withdrawn') return null;

    if (credentialExpiresAt !== undefined) {
      if (
        !Number.isSafeInteger(credentialExpiresAt) ||
        credentialExpiresAt <= timestamp ||
        credentialExpiresAt >
          timestamp + ACQUISITION_RETENTION_MS ||
        (
          current &&
          current.expiresAt !== credentialExpiresAt
        )
      ) {
        throw new Error('Invalid withdrawal expiration.');
      }
    }

    const expiresAt =
      credentialExpiresAt ??
      current?.expiresAt ??
      timestamp + ACQUISITION_RETENTION_MS;

    return {
      version: 1,
      visitorKey,
      status: 'withdrawn',
      consent: 'denied',
      withdrawnAt: timestamp,
      expiresAt,
    };
  }, retryDelays);
}
