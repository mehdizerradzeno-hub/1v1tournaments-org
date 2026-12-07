import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyAcquisitionAccount,
  acquisitionInternalStatus,
} from '../netlify/functions/_acquisition-classification.mjs';

const environment = {
  FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS:
    'acct-founder',
  FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS:
    'acct-dev-1, acct-dev-2',
  FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS:
    'acct-qa-1 acct-qa-2',
};

function classify(account, sessionPresent = true) {
  return classifyAcquisitionAccount({
    account,
    sessionPresent,
    environment,
  });
}

test('founder traffic is excluded', () => {
  assert.equal(classify({
    id: 'acct-founder',
  }), 'internal');
});

test('developer traffic is excluded', () => {
  for (const id of ['acct-dev-1', 'acct-dev-2']) {
    assert.equal(classify({ id }), 'internal');
  }
});

test('QA traffic is excluded', () => {
  for (const id of ['acct-qa-1', 'acct-qa-2']) {
    assert.equal(classify({ id }), 'internal');
  }
});

test('canonical founder aliases are excluded', () => {
  assert.equal(classify({
    id: 'acct-alias',
    canonicalAccountId: 'acct-founder',
  }), 'internal');
});

test('excluded account IDs cannot bypass classification through aliases', () => {
  assert.equal(classify({
    id: 'acct-dev-1',
    canonicalAccountId: 'acct-other',
  }), 'internal');
});

test('ordinary accounts remain eligible', () => {
  assert.equal(classify({
    id: 'acct-player',
  }), 'organic');
});

test('approved tournament hosts remain eligible', () => {
  assert.equal(classify({
    id: 'acct-host',
    hostApproved: true,
  }), 'organic');
});

test('anonymous visitors remain eligible', () => {
  assert.equal(classify(null, false), 'anonymous');
});

test('unresolved authenticated sessions fail closed', () => {
  assert.equal(classify(null, true), 'unresolved');
});

test('malformed accounts fail closed', () => {
  assert.equal(classify({}), 'unresolved');

  assert.equal(classify({
    id: 'x'.repeat(257),
  }), 'unresolved');
});

test('missing founder configuration prevents collection', () => {
  assert.equal(classifyAcquisitionAccount({
    account: null,
    environment: {},
  }), 'unresolved');
});

test('classification maps to fail-closed ingestion status', () => {
  assert.equal(
    acquisitionInternalStatus('internal'), true
  );

  assert.equal(
    acquisitionInternalStatus('organic'), false
  );

  assert.equal(
    acquisitionInternalStatus('anonymous'), false
  );

  assert.equal(
    acquisitionInternalStatus('unresolved'), null
  );

  assert.equal(
    acquisitionInternalStatus('unknown'), null
  );
});
