import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';

import {
  ACQUISITION_BROWSER_KEY,
  ACQUISITION_MAX_AGE_MS,
  readAcquisitionConsent,
  setAcquisitionConsent,
  getAcquisitionBrowser,
} from '../src/lib/acquisitionBrowserStorage.js';

function fixture() {
  const records = new Map();

  const storage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  };

  const options = {
    storage,
    cryptoValue: webcrypto,
    navigatorValue: {},
    now: 1800000000000,
  };

  return { records, storage, options };
}

test('no identifier exists before explicit consent', () => {
  const f = fixture();

  assert.equal(readAcquisitionConsent(f.options), 'undecided');
  assert.equal(getAcquisitionBrowser(f.options), null);
  assert.equal(f.records.size, 0);
});

test('consenting browser retains its identifier across visits', () => {
  const f = fixture();

  assert.equal(setAcquisitionConsent('granted', f.options), true);

  const first = getAcquisitionBrowser(f.options);
  const later = getAcquisitionBrowser({
    ...f.options,
    now: f.options.now + 86400000,
  });

  assert.ok(first?.id);
  assert.deepEqual(first, later);
});

test('independent browsers have independent identifiers', () => {
  const a = fixture();
  const b = fixture();

  setAcquisitionConsent('granted', a.options);
  setAcquisitionConsent('granted', b.options);

  assert.notEqual(
    getAcquisitionBrowser(a.options).id,
    getAcquisitionBrowser(b.options).id
  );
});

test('withdrawal removes the local identifier', () => {
  const f = fixture();

  setAcquisitionConsent('granted', f.options);
  getAcquisitionBrowser(f.options);

  assert.equal(setAcquisitionConsent('denied', f.options), true);
  assert.equal(f.records.has(ACQUISITION_BROWSER_KEY), false);
  assert.equal(getAcquisitionBrowser(f.options), null);
});

test('renewed consent starts a new browser identity', () => {
  const f = fixture();

  setAcquisitionConsent('granted', f.options);
  const first = getAcquisitionBrowser(f.options);

  setAcquisitionConsent('denied', f.options);
  setAcquisitionConsent('granted', f.options);

  assert.notEqual(
    getAcquisitionBrowser(f.options).id,
    first.id
  );
});

test('expired identifiers rotate after 90 days', () => {
  const f = fixture();

  setAcquisitionConsent('granted', f.options);
  const first = getAcquisitionBrowser(f.options);

  const expired = getAcquisitionBrowser({
    ...f.options,
    now: f.options.now + ACQUISITION_MAX_AGE_MS,
  });

  assert.notEqual(expired.id, first.id);
});

test('privacy signals override previously granted consent', () => {
  const f = fixture();

  setAcquisitionConsent('granted', f.options);
  getAcquisitionBrowser(f.options);

  assert.equal(getAcquisitionBrowser({
    ...f.options,
    navigatorValue: { globalPrivacyControl: true },
  }), null);

  assert.equal(f.records.has(ACQUISITION_BROWSER_KEY), false);
});

test('internal browser traffic is suppressed', () => {
  const f = fixture();

  setAcquisitionConsent('granted', f.options);

  assert.equal(getAcquisitionBrowser({
    ...f.options,
    internal: true,
  }), null);
});

test('unavailable browser storage fails closed', () => {
  assert.equal(getAcquisitionBrowser({
    storage: null,
  }), null);

  assert.equal(setAcquisitionConsent('granted', {
    storage: null,
  }), false);
});
