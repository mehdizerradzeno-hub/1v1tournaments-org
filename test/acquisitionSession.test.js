import assert from 'node:assert/strict';
import test from 'node:test';

import {
  resolveAcquisitionSession,
  requestPrivacyRestricted,
} from '../netlify/functions/_acquisition-session.mjs';

const environment = {
  FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
    'acct-founder',
  FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS:
    'acct-developer',
  FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS:
    'acct-qa',
};

function fixture(overrides = {}) {
  const account = {
    id: 'acct-organic',
    canonicalAccountId: 'acct-organic',
    email: 'synthetic@example.test',
  };

  return {
    sessionPresent: true,
    resolveSession: async () => account,
    resolvePersistedAccount: async () => account,
    isDeleted: async () => false,
    environment,
    ...overrides,
  };
}

test('anonymous visitors require no account storage reads', async () => {
  const result = await resolveAcquisitionSession({
    sessionPresent: false,
    environment,
    resolveSession() {
      throw new Error('Unexpected session read');
    },
  });

  assert.equal(result, false);
});

test('persisted organic accounts remain eligible', async () => {
  assert.equal(
    await resolveAcquisitionSession(fixture()),
    false
  );
});

test('persisted founder, developer and QA accounts are excluded', async () => {
  for (const id of [
    'acct-founder',
    'acct-developer',
    'acct-qa',
  ]) {
    const account = {
      id,
      email: 'synthetic@example.test',
    };

    assert.equal(await resolveAcquisitionSession(
      fixture({
        resolveSession: async () => account,
        resolvePersistedAccount: async () => account,
      })
    ), true);
  }
});

test('unresolved session cookies fail closed', async () => {
  assert.equal(await resolveAcquisitionSession(
    fixture({
      resolveSession: async () => null,
    })
  ), null);
});

test('missing persisted accounts fail closed', async () => {
  assert.equal(await resolveAcquisitionSession(
    fixture({
      resolvePersistedAccount: async () => null,
    })
  ), null);
});

test('persisted identity mismatches fail closed', async () => {
  assert.equal(await resolveAcquisitionSession(
    fixture({
      resolvePersistedAccount: async () => ({
        id: 'acct-other',
      }),
    })
  ), null);
});

test('canonical identity mismatches fail closed', async () => {
  assert.equal(await resolveAcquisitionSession(
    fixture({
      resolvePersistedAccount: async () => ({
        id: 'acct-organic',
        canonicalAccountId: 'acct-other',
      }),
    })
  ), null);
});

test('deleted accounts cannot participate in acquisition collection', async () => {
  assert.equal(await resolveAcquisitionSession(
    fixture({
      isDeleted: async () => true,
    })
  ), null);
});

test('deleted canonical identities are excluded', async () => {
  const account = {
    id: 'acct-alias',
    canonicalAccountId: 'acct-canonical',
    email: 'synthetic@example.test',
  };

  assert.equal(await resolveAcquisitionSession(
    fixture({
      resolveSession: async () => account,
      resolvePersistedAccount: async () => account,
      isDeleted: async id => id === 'acct-canonical',
    })
  ), null);
});

test('storage failures cannot authorize collection', async () => {
  await assert.rejects(
    resolveAcquisitionSession(fixture({
      resolvePersistedAccount: async () => {
        throw new Error('Synthetic storage failure');
      },
    })),
    /Synthetic storage failure/
  );
});

test('server-side privacy headers suppress collection', () => {
  for (const headers of [
    { 'sec-gpc': '1' },
    { 'Sec-GPC': '1' },
    { dnt: '1' },
    { DNT: '1' },
    { dnt: 'yes' },
  ]) {
    assert.equal(requestPrivacyRestricted(headers), true);
  }
});

test('absent privacy headers do not imply consent', () => {
  assert.equal(requestPrivacyRestricted({}), false);
  assert.equal(requestPrivacyRestricted({
    'sec-gpc': '0',
    dnt: '0',
  }), false);
});
