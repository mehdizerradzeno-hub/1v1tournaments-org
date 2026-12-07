import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';

import {
  classifyAcquisitionSource,
  acquisitionCollectionAllowed,
  createAcquisitionBrowserId,
  isValidAcquisitionBrowserId,
} from '../src/lib/acquisitionAnalytics.js';

const site = 'https://1v1tournaments.org/';

test('explicit consent is required', () => {
  assert.equal(acquisitionCollectionAllowed(), false);
  assert.equal(acquisitionCollectionAllowed({
    consent: 'denied',
  }), false);
  assert.equal(acquisitionCollectionAllowed({
    consent: 'granted',
    navigatorValue: {},
  }), true);
});

test('privacy signals override consent', () => {
  for (const navigatorValue of [
    { globalPrivacyControl: true },
    { doNotTrack: '1' },
    { doNotTrack: 'yes' },
  ]) {
    assert.equal(acquisitionCollectionAllowed({
      consent: 'granted',
      navigatorValue,
    }), false);
  }
});

test('internal traffic is excluded', () => {
  assert.equal(acquisitionCollectionAllowed({
    consent: 'granted',
    navigatorValue: {},
    internal: true,
  }), false);
});

test('campaign attribution takes priority over referrer', () => {
  assert.equal(classifyAcquisitionSource({
    locationUrl: site + '?utm_source=LinkedIn',
    referrer: 'https://google.com/search?q=private',
  }), 'linkedin');
});

test('recognized external sources are classified', () => {
  for (const [domain, source] of [
    ['www.google.com', 'google'],
    ['www.linkedin.com', 'linkedin'],
    ['old.reddit.com', 'reddit'],
    ['discord.gg', 'discord'],
  ]) {
    assert.equal(classifyAcquisitionSource({
      locationUrl: site,
      referrer: 'https://' + domain + '/private?token=secret',
    }), source);
  }
});

test('internal referrals and absent referrers are not acquisition sources', () => {
  for (const referrer of [
    '',
    'https://1v1tournaments.org/account',
    'https://1v1spades.com/',
    'https://1v1euchre.com/',
  ]) {
    assert.equal(classifyAcquisitionSource({
      locationUrl: site,
      referrer,
    }), 'direct_unknown');
  }
});

test('untrusted attribution values cannot leak arbitrary text', () => {
  assert.equal(classifyAcquisitionSource({
    locationUrl: site + '?utm_source=private-email@example.com',
  }), 'other_campaign');

  assert.equal(classifyAcquisitionSource({
    locationUrl: site + '?utm_source=constructor',
  }), 'other_campaign');

  assert.equal(classifyAcquisitionSource({
    locationUrl: site,
    referrer: 'https://linkedin.com.attacker.invalid/',
  }), 'other_referral');
});

test('browser identifiers are random and validated', () => {
  const first = createAcquisitionBrowserId(webcrypto);
  const second = createAcquisitionBrowserId(webcrypto);

  assert.ok(isValidAcquisitionBrowserId(first));
  assert.ok(isValidAcquisitionBrowserId(second));
  assert.notEqual(first, second);
  assert.equal(isValidAcquisitionBrowserId('account-123'), false);
  assert.equal(createAcquisitionBrowserId({}), null);
});
