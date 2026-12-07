import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACQUISITION_STATE_KEY,
  readAcquisitionState,
  changeAcquisitionConsent,
  excludeInternalBrowser,
  getAcquisitionCredential,
  storeAcquisitionCredential,
  queueAcquisitionWithdrawal,
  getPendingAcquisitionWithdrawal,
  acknowledgeAcquisitionWithdrawal,
} from '../src/lib/acquisitionCredentialStorage.js';

function fixture() {
  const records = new Map();

  const storage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  };

  const now = 1800000000000;

  const options = {
    storage,
    now,
    navigatorValue: {},
  };

  const credential = {
    credential: 'synthetic.payload',
    expiresAt: now + 86400000,
  };

  function grant() {
    return changeAcquisitionConsent(
      'granted', options
    );
  }

  function initialize() {
    grant();

    return storeAcquisitionCredential(
      credential, options
    );
  }

  return {
    records,
    storage,
    options,
    credential,
    grant,
    initialize,
  };
}

test('no credential exists before explicit consent', () => {
  const f = fixture();

  assert.equal(
    readAcquisitionState(f.options).consent,
    'undecided'
  );

  assert.equal(
    getAcquisitionCredential(f.options), null
  );

  assert.equal(f.records.size, 0);
});

test('server credentials cannot be stored before consent', () => {
  const f = fixture();

  assert.equal(
    storeAcquisitionCredential(
      f.credential, f.options
    ),
    false
  );
});

test('consenting browsers retain server credentials', () => {
  const f = fixture();

  assert.equal(f.initialize(), true);

  assert.deepEqual(
    getAcquisitionCredential(f.options),
    f.credential
  );
});

test('credentials cannot be replaced before expiration', () => {
  const f = fixture();

  f.initialize();

  assert.equal(storeAcquisitionCredential({
    ...f.credential,
    credential: 'different.payload',
  }, f.options), false);
});

test('expired credentials are unavailable for visits', () => {
  const f = fixture();

  f.initialize();

  assert.equal(getAcquisitionCredential({
    ...f.options,
    now: f.credential.expiresAt,
  }), null);
});

test('withdrawal stops collection and preserves deletion credentials', () => {
  const f = fixture();

  f.initialize();

  assert.equal(
    changeAcquisitionConsent('denied', f.options),
    true
  );

  assert.equal(
    getAcquisitionCredential(f.options), null
  );

  assert.deepEqual(
    getPendingAcquisitionWithdrawal(f.options),
    f.credential
  );
});

test('pending withdrawals survive browser reloads', () => {
  const f = fixture();

  f.initialize();
  changeAcquisitionConsent('denied', f.options);

  assert.deepEqual(
    getPendingAcquisitionWithdrawal({
      ...f.options,
      storage: f.storage,
    }),
    f.credential
  );
});

test('renewed consent cannot bypass outstanding withdrawal', () => {
  const f = fixture();

  f.initialize();
  changeAcquisitionConsent('denied', f.options);
  f.grant();

  assert.equal(
    storeAcquisitionCredential({
      ...f.credential,
      credential: 'new.payload',
    }, f.options),
    false
  );
});

test('only matching withdrawal acknowledgements clear pending credentials', () => {
  const f = fixture();

  f.initialize();
  queueAcquisitionWithdrawal(f.options);

  assert.equal(
    acknowledgeAcquisitionWithdrawal(
      'incorrect.payload', f.options
    ),
    false
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );

  assert.equal(
    acknowledgeAcquisitionWithdrawal(
      f.credential.credential, f.options
    ),
    true
  );

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );
});

test('new consent can initialize after confirmed withdrawal', () => {
  const f = fixture();

  f.initialize();
  changeAcquisitionConsent('denied', f.options);

  acknowledgeAcquisitionWithdrawal(
    f.credential.credential, f.options
  );

  f.grant();

  assert.equal(storeAcquisitionCredential({
    ...f.credential,
    credential: 'new.payload',
  }, f.options), true);
});

test('internal browser exclusion persists independently of consent', () => {
  const f = fixture();

  f.initialize();

  assert.equal(
    excludeInternalBrowser(f.options), true
  );

  f.grant();

  assert.equal(
    readAcquisitionState(f.options).internal, true
  );

  assert.equal(
    getAcquisitionCredential(f.options), null
  );

  assert.deepEqual(
    getPendingAcquisitionWithdrawal(f.options),
    f.credential
  );
});

test('privacy signals prevent credential use and storage', () => {
  const f = fixture();

  f.initialize();

  const options = {
    ...f.options,
    navigatorValue: {
      globalPrivacyControl: true,
    },
  };

  assert.equal(
    getAcquisitionCredential(options), null
  );

  assert.equal(
    storeAcquisitionCredential(
      f.credential, options
    ),
    false
  );
});

test('malformed persistent states fail closed', () => {
  const f = fixture();

  f.storage.setItem(
    ACQUISITION_STATE_KEY, '{"broken":true}'
  );

  assert.equal(
    readAcquisitionState(f.options), null
  );

  assert.equal(
    getAcquisitionCredential(f.options), null
  );

  assert.equal(f.grant(), false);
});

test('unavailable storage cannot enable collection', () => {
  assert.equal(
    changeAcquisitionConsent('granted', {
      storage: null,
    }),
    false
  );

  assert.equal(
    getAcquisitionCredential({ storage: null }),
    null
  );
});
