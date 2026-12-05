
const MAX_ACCOUNTS_PER_REPORT = 5000;
const READ_BATCH_SIZE = 8;

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function easternDate(value) {
  const parts = Object.fromEntries(
    dateFormatter.formatToParts(value)
      .map(part => [part.type, part.value])
  );

  return `${parts.year}-${parts.month}-${parts.day}`;
}

function configuredIds(value) {
  return new Set(
    String(value || '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean)
  );
}

function calendarDays(today, count) {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(
      date.getUTCDate() - (count - index - 1)
    );
    return date.toISOString().slice(0, 10);
  });
}

// Server-only reader. Storage access is injected so
// no credentials or network requests are needed in tests.
export async function readPlayerRegistrationAnalytics({
  pages,
  readAccount,
  isDeleted,
  now = new Date(),
  environment = process.env,
}) {
  if (!Number.isFinite(now.getTime())) {
    throw new Error('Invalid reporting date');
  }

  const excluded = new Set([
    ...configuredIds(
      environment.FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS
    ),
    ...configuredIds(
      environment.FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS
    ),
  ]);

  const accounts = new Map();
  const seenKeys = new Set();

  async function inspect(key) {
    const account = await readAccount(key);

    if (!account || typeof account !== 'object') {
      throw new Error('Account inventory incomplete');
    }

    const id = String(account.id || '').trim();
    const canonical = String(
      account.canonicalAccountId || id
    ).trim();

    if (
      !id || !canonical ||
      id.length > 256 ||
      canonical.length > 256
    ) {
      throw new Error('Invalid account inventory record');
    }

    const deleted =
      Boolean(await isDeleted(id)) ||
      (canonical !== id &&
        Boolean(await isDeleted(canonical)));

    const createdAt = Date.parse(account.createdAt);

    return {
      canonical,
      deleted,
      internal: excluded.has(id) || excluded.has(canonical),
      verified: account.emailVerified !== false,
      createdAt:
        Number.isFinite(createdAt) &&
        createdAt <= now.getTime()
          ? createdAt
          : null,
    };
  }

  for await (const page of pages) {
    if (!Array.isArray(page.blobs)) {
      throw new Error('Invalid account inventory page');
    }

    const keys = [];

    for (const blob of page.blobs) {
      if (typeof blob.key !== 'string' || !blob.key) {
        throw new Error('Invalid account inventory key');
      }

      if (seenKeys.has(blob.key)) continue;

      seenKeys.add(blob.key);
      keys.push(blob.key);

      if (seenKeys.size > MAX_ACCOUNTS_PER_REPORT) {
        throw new Error('Account inventory limit exceeded');
      }
    }

    for (
      let offset = 0;
      offset < keys.length;
      offset += READ_BATCH_SIZE
    ) {
      const records = await Promise.all(
        keys.slice(offset, offset + READ_BATCH_SIZE)
          .map(inspect)
      );

      for (const record of records) {
        const previous = accounts.get(record.canonical);

        if (!previous) {
          accounts.set(record.canonical, record);
          continue;
        }

        previous.deleted ||= record.deleted;
        previous.internal ||= record.internal;
        previous.verified ||= record.verified;

        if (
          record.createdAt !== null &&
          (
            previous.createdAt === null ||
            record.createdAt < previous.createdAt
          )
        ) {
          previous.createdAt = record.createdAt;
        }
      }
    }
  }

  const today = easternDate(now);

  const daily = new Map(
    calendarDays(today, 30).map(date => [date, 0])
  );

  let currentRegisteredAccounts = 0;
  let currentOrganicAccounts = 0;
  let verifiedOrganicAccounts = 0;
  let unknownOrganicRegistrationDates = 0;

  for (const account of accounts.values()) {
    if (account.deleted) continue;

    currentRegisteredAccounts++;

    if (account.internal) continue;

    currentOrganicAccounts++;

    if (account.verified) verifiedOrganicAccounts++;

    if (account.createdAt === null) {
      unknownOrganicRegistrationDates++;
      continue;
    }

    const date = easternDate(
      new Date(account.createdAt)
    );

    if (daily.has(date)) {
      daily.set(date, daily.get(date) + 1);
    }
  }

  return {
    version: 1,
    source: 'current-hub-account-inventory',
    timezone: 'America/New_York',
    asOf: now.toISOString(),
    currentRegisteredAccounts,
    currentOrganicAccounts,
    verifiedOrganicAccounts,
    unknownOrganicRegistrationDates,
    organicRegistrationsToday: daily.get(today),
    organicRegistrations30d:
      [...daily.values()].reduce((a, b) => a + b, 0),
    dailyRegistrations: [...daily].map(
      ([date, registrations]) => ({ date, registrations })
    ),
    historicalDeletedAccountsIncluded: false,
  };
}
