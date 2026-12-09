
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  readPlayerRegistrationAnalytics,
} from '../netlify/functions/_player-registration-analytics.mjs';

const now = new Date('2026-12-04T20:00:00Z');

function account(id, createdAt, extra = {}) {
  return {
    id,
    canonicalAccountId: id,
    createdAt,
    email: 'private@example.invalid',
    password: { hash: 'private-hash' },
    ...extra,
  };
}

function fixture(records, deleted = [], environment = {}) {
  const entries = Object.entries(records);

  return {
    now,
    environment,
    pages: [
      {
        blobs: entries.slice(0, 2)
          .map(([key]) => ({ key })),
      },
      {
        blobs: entries.slice(2)
          .map(([key]) => ({ key })),
      },
    ],
    readAccount: async key => records[key],
    isDeleted: async id => deleted.includes(id),
  };
}

test('reads every inventory page', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('a', '2026-12-04T12:00:00Z'),
      b: account('b', '2026-12-04T13:00:00Z'),
      c: account('c', '2026-12-03T12:00:00Z'),
    })
  );

  assert.equal(report.currentRegisteredAccounts, 3);
  assert.equal(report.registrationsOutsideKnownInternalListsToday, 2);
  assert.equal(report.registrationsOutsideKnownInternalLists30d, 3);
});

test('canonical aliases are not double counted', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('canonical-a', '2026-12-04T12:00:00Z'),
      b: account('legacy-a', '2026-12-03T12:00:00Z', {
        canonicalAccountId: 'canonical-a',
      }),
    })
  );

  assert.equal(report.currentRegisteredAccounts, 1);
  assert.equal(report.registrationsOutsideKnownInternalListsToday, 0);
  assert.equal(report.registrationsOutsideKnownInternalLists30d, 1);
});

test('developer and QA accounts excluded from external inventory counts', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('human', '2026-12-04T12:00:00Z'),
      b: account('developer', '2026-12-04T12:00:00Z'),
      c: account('qa', '2026-12-04T12:00:00Z'),
    }, [], {
      FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS: 'developer',
      FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS: 'qa',
    })
  );

  assert.equal(report.currentRegisteredAccounts, 3);
  assert.equal(report.currentAccountsOutsideKnownInternalLists, 1);
  assert.equal(report.registrationsOutsideKnownInternalListsToday, 1);
});

test('deletion markers exclude entire canonical identity', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('canonical-a', '2026-12-04T12:00:00Z'),
      b: account('legacy-a', '2026-12-03T12:00:00Z', {
        canonicalAccountId: 'canonical-a',
      }),
      c: account('active', '2026-12-04T12:00:00Z'),
    }, ['legacy-a'])
  );

  assert.equal(report.currentRegisteredAccounts, 1);
  assert.equal(report.registrationsOutsideKnownInternalListsToday, 1);
});

test('registration dates follow Eastern midnight', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('a', '2026-12-04T04:59:59Z'),
      b: account('b', '2026-12-04T05:00:00Z'),
    })
  );

  assert.equal(report.registrationsOutsideKnownInternalListsToday, 1);
  assert.equal(report.dailyRegistrations.length, 30);
  assert.deepEqual(report.dailyRegistrations.at(-2), {
    date: '2026-12-03',
    registrations: 1,
  });
});

test('unknown creation dates are not fabricated', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('a', 'invalid'),
      b: account('b', '2026-12-04T12:00:00Z', {
        emailVerified: false,
      }),
    })
  );

  assert.equal(report.currentAccountsOutsideKnownInternalLists, 2);
  assert.equal(report.provenVerifiedAccounts, 0);
  assert.equal(report.legacyUnknownVerificationAccounts, 1);
  assert.equal(report.verificationRequiredAccounts, 1);
  assert.equal(report.unknownRegistrationDatesOutsideKnownInternalLists, 1);
  assert.equal(report.registrationsOutsideKnownInternalListsToday, 1);
});

test('report contains aggregates only', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('private-canonical-id', '2026-12-04T12:00:00Z'),
    })
  );

  assert.doesNotMatch(
    JSON.stringify(report),
    /private-canonical-id|private@example|private-hash/
  );
});

test('incomplete inventory fails instead of returning partial totals', async () => {
  const input = fixture({
    a: account('a', '2026-12-04T12:00:00Z'),
  });

  input.readAccount = async () => null;

  await assert.rejects(
    readPlayerRegistrationAnalytics(input),
    /inventory incomplete/
  );
});

test('storage limit prevents unbounded account reads', async () => {
  const input = fixture({});

  input.pages = [{
    blobs: Array.from(
      { length: 5001 },
      (_, index) => ({ key: String(index) })
    ),
  }];

  input.readAccount = async () => {
    throw new Error('Unexpected account read');
  };

  await assert.rejects(
    readPlayerRegistrationAnalytics(input),
    /inventory limit exceeded/
  );
});


test('founder and whitespace-separated internal IDs are excluded', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('founder', '2026-12-04T12:00:00Z'),
      b: account('developer', '2026-12-04T12:00:00Z'),
      c: account('qa', '2026-12-04T12:00:00Z'),
      d: account('external', '2026-12-04T12:00:00Z'),
    }, [], {
      FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS: 'founder',
      FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS: 'developer another',
      FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS: 'qa',
    })
  );

  assert.equal(report.currentRegisteredAccounts, 4);
  assert.equal(report.currentKnownInternalAccounts, 3);
  assert.equal(report.currentAccountsOutsideKnownInternalLists, 1);
  assert.equal(report.confirmedOrganicAccounts, null);
  assert.equal(report.registrationsOutsideKnownInternalLists30d, 1);
});

test('legacy flags alone never establish proven verification', async () => {
  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: account('legacy-true', '2026-12-04T12:00:00Z', {
        emailVerified: true,
      }),
      b: account('legacy-missing', '2026-12-04T12:00:00Z'),
      c: account('unverified', '2026-12-04T12:00:00Z', {
        emailVerified: false,
      }),
    })
  );

  assert.equal(report.provenVerifiedAccounts, 0);
  assert.equal(report.legacyUnknownVerificationAccounts, 2);
  assert.equal(report.verificationRequiredAccounts, 1);
  assert.equal(report.unresolvedVerificationAccounts, 0);
  assert.equal(report.currentAccountsOutsideKnownInternalLists, 3);
});


test('proven email verification is counted independently of legacy flags', async () => {
  const { emailVerificationEvidenceForAccount } =
    await import('../netlify/functions/_email-verification.mjs');

  const verified = account(
    'verified-player',
    '2026-12-03T12:00:00Z',
    {
      email: 'verified@example.invalid',
      emailVerified: true,
    }
  );

  verified.emailVerification =
    emailVerificationEvidenceForAccount(
      verified,
      '2026-12-04T12:00:00Z'
    );

  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: verified,
      b: account('legacy-player', '2026-12-03T12:00:00Z', {
        emailVerified: true,
      }),
      c: account('unverified-player', '2026-12-03T12:00:00Z', {
        emailVerified: false,
      }),
      d: account('founder-player', '2026-12-03T12:00:00Z'),
    }, [], {
      FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS: 'founder-player',
    })
  );

  assert.equal(report.version, 2);
  assert.equal(report.currentRegisteredAccounts, 4);
  assert.equal(report.currentKnownInternalAccounts, 1);
  assert.equal(report.currentAccountsOutsideKnownInternalLists, 3);
  assert.equal(report.provenVerifiedAccounts, 1);
  assert.equal(report.legacyUnknownVerificationAccounts, 1);
  assert.equal(report.verificationRequiredAccounts, 1);
  assert.equal(report.unresolvedVerificationAccounts, 0);
  assert.equal(report.recentlyRegisteredProvenVerifiedAccounts, 1);
  assert.equal(report.registrationsOutsideKnownInternalLists30d, 3);
  assert.equal(report.confirmedOrganicAccounts, null);
});

test('conflicting canonical alias verification is unresolved', async () => {
  const { emailVerificationEvidenceForAccount } =
    await import('../netlify/functions/_email-verification.mjs');

  const verified = account(
    'canonical-player',
    '2026-12-03T12:00:00Z',
    {
      email: 'canonical@example.invalid',
      emailVerified: true,
    }
  );

  verified.emailVerification =
    emailVerificationEvidenceForAccount(
      verified,
      '2026-12-04T12:00:00Z'
    );

  const report = await readPlayerRegistrationAnalytics(
    fixture({
      a: verified,
      b: account('legacy-alias', '2026-12-03T12:00:00Z', {
        canonicalAccountId: 'canonical-player',
        emailVerified: false,
      }),
    })
  );

  assert.equal(report.currentRegisteredAccounts, 1);
  assert.equal(report.provenVerifiedAccounts, 0);
  assert.equal(report.unresolvedVerificationAccounts, 1);
  assert.equal(report.recentlyRegisteredProvenVerifiedAccounts, 0);
});

test('changed email invalidates verification in registration reporting', async () => {
  const { emailVerificationEvidenceForAccount } =
    await import('../netlify/functions/_email-verification.mjs');

  const verified = account(
    'changed-email-player',
    '2026-12-03T12:00:00Z',
    {
      email: 'original@example.invalid',
      emailVerified: true,
    }
  );

  verified.emailVerification =
    emailVerificationEvidenceForAccount(
      verified,
      '2026-12-04T12:00:00Z'
    );

  verified.email = 'changed@example.invalid';

  const report = await readPlayerRegistrationAnalytics(
    fixture({ a: verified })
  );

  assert.equal(report.currentRegisteredAccounts, 1);
  assert.equal(report.provenVerifiedAccounts, 0);
  assert.equal(report.recentlyRegisteredProvenVerifiedAccounts, 0);
});
