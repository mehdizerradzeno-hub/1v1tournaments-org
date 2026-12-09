import { emailVerificationForAccount } from './_email-verification.mjs';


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
      .split(/[\s,]+/)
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
      environment.FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS
    ),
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
      verificationStatuses: new Set([
        emailVerificationForAccount(account).status
      ]),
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
        for (const status of record.verificationStatuses) {
          previous.verificationStatuses.add(status);
        }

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
  let currentAccountsOutsideKnownInternalLists = 0;
  let currentKnownInternalAccounts = 0;
  let provenVerifiedAccounts = 0;
  let legacyUnknownVerificationAccounts = 0;
  let verificationRequiredAccounts = 0;
  let unresolvedVerificationAccounts = 0;
  let recentlyRegisteredProvenVerifiedAccounts = 0;
  let unknownRegistrationDatesOutsideKnownInternalLists = 0;

  for (const account of accounts.values()) {
    if (account.deleted) continue;

    currentRegisteredAccounts++;

    if (account.internal) {
      currentKnownInternalAccounts++;
      continue;
    }

    currentAccountsOutsideKnownInternalLists++;

    const status = account.verificationStatuses.size === 1
      ? [...account.verificationStatuses][0]
      : 'unresolved';

    if (status === 'verified') {
      provenVerifiedAccounts++;
    } else if (status === 'legacy_unknown') {
      legacyUnknownVerificationAccounts++;
    } else if (status === 'required') {
      verificationRequiredAccounts++;
    } else {
      unresolvedVerificationAccounts++;
    }

    if (account.createdAt === null) {
      unknownRegistrationDatesOutsideKnownInternalLists++;
      continue;
    }

    const date = easternDate(
      new Date(account.createdAt)
    );

    if (daily.has(date)) {
      daily.set(date, daily.get(date) + 1);

      if (status === 'verified') {
        recentlyRegisteredProvenVerifiedAccounts++;
      }
    }
  }

  return {
    version: 2,
    source: 'current-hub-account-inventory',
    timezone: 'America/New_York',
    asOf: now.toISOString(),
    currentRegisteredAccounts,
    currentAccountsOutsideKnownInternalLists,
    currentKnownInternalAccounts,
    provenVerifiedAccounts,
    legacyUnknownVerificationAccounts,
    verificationRequiredAccounts,
    unresolvedVerificationAccounts,
    recentlyRegisteredProvenVerifiedAccounts,
    confirmedOrganicAccounts: null,
    unknownRegistrationDatesOutsideKnownInternalLists,
    registrationsOutsideKnownInternalListsToday: daily.get(today),
    registrationsOutsideKnownInternalLists30d:
      [...daily.values()].reduce((a, b) => a + b, 0),
    dailyRegistrations: [...daily].map(
      ([date, registrations]) => ({ date, registrations })
    ),
    historicalDeletedAccountsIncluded: false,
  };
}
