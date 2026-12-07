import test from 'node:test';
import assert from 'node:assert/strict';

import {
  googlePageMetadata
} from '../src/lib/googleAnalyticsRoutes.js';

import {
  readGoogleTrackingContext,
  checkGoogleEligibility,
  createGooglePageTracker
} from '../src/lib/googleAnalyticsTracker.js';

import {
  writeGoogleConsent
} from '../src/lib/googleAnalyticsConsent.js';

const origin = 'https://1v1tournaments.org';

function metadata(path = '/') {
  return googlePageMetadata({
    locationUrl: origin + path
  });
}

test('known public routes are measurable', () => {
  for (const route of [
    '/',
    '/games/spades',
    '/games/euchre',
    '/tournaments',
    '/leagues'
  ]) {
    assert.equal(metadata(route).route, route);
  }
});

test('private and arbitrary routes are excluded', () => {
  for (const route of [
    '/account',
    '/admin',
    '/admin/analytics',
    '/hosting',
    '/connect/spades',
    '/players/private-handle',
    '/tournaments/private-invite',
    '/check-in/private-invite',
    '/overlay',
    '/unknown'
  ]) {
    assert.equal(metadata(route), null);
  }
});

test('arbitrary query parameters and fragments are blocked', () => {
  for (const route of [
    '/?email=test@example.invalid',
    '/?token=secret',
    '/?utm_source=private-value',
    '/?utm_campaign=unverified-value',
    '/?utm_source=linkedin&utm_source=reddit',
    '/?utm_medium=unverified',
    '/#private-token'
  ]) {
    assert.equal(metadata(route), null);
  }
});

test('recognized campaign metadata is sanitized', () => {
  const result = googlePageMetadata({
    locationUrl:
      origin + '/?utm_source=linkedin&utm_medium=social',
    referrer:
      'https://linkedin.com/private/profile?email=secret'
  });

  assert.equal(result.page_location, origin + '/');
  assert.equal(result.page_title, 'Home');
  assert.equal(result.campaign_source, 'linkedin');
  assert.equal(result.campaign_medium, 'social');
  assert.equal(result.page_referrer, 'https://linkedin.com/');
  assert.equal(result.acquisition_source, 'linkedin');

  assert.doesNotMatch(
    JSON.stringify(result),
    /private|secret|email=/
  );
});

test('unknown referrer data is not transmitted', () => {
  const result = googlePageMetadata({
    locationUrl: origin,
    referrer: 'https://example.invalid/private?token=secret'
  });

  assert.equal(result.page_referrer, '');
  assert.equal(result.acquisition_source, 'other_referral');
});

test('unsupported origins cannot be measured', () => {
  assert.equal(
    googlePageMetadata({
      locationUrl: 'https://example.invalid/'
    }),
    null
  );
});

test('feature flag and consent are required', () => {
  const values = new Map();

  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };

  const context = {
    enabled: true,
    measurementId: 'G-LEDYVE5RVG',
    storage,
    navigatorValue: {},
    locationValue: { href: origin },
    documentValue: { referrer: '' }
  };

  assert.equal(
    readGoogleTrackingContext(context).allowed,
    false
  );

  writeGoogleConsent('granted', {
    storage,
    navigatorValue: {}
  });

  assert.equal(
    readGoogleTrackingContext(context).allowed,
    true
  );

  assert.equal(
    readGoogleTrackingContext({
      ...context,
      enabled: false
    }).allowed,
    false
  );

  assert.equal(
    readGoogleTrackingContext({
      ...context,
      measurementId: 'invalid'
    }).allowed,
    false
  );

  assert.equal(
    readGoogleTrackingContext({
      ...context,
      navigatorValue: { globalPrivacyControl: true }
    }).allowed,
    false
  );
});

test('eligibility requires a positive server response', async () => {
  for (const [status, body, expected] of [
    [200, { eligible: true }, true],
    [200, { eligible: false }, false],
    [200, { eligible: 'true' }, false],
    [503, { eligible: true }, false],
    [404, {}, false]
  ]) {
    const result = await checkGoogleEligibility({
      fetchValue: async (url, options) => {
        assert.equal(options.method, 'POST');
        assert.equal(options.credentials, 'same-origin');
        assert.equal(options.cache, 'no-store');

        return Response.json(body, { status });
      }
    });

    assert.equal(result, expected);
  }
});

function setup(check = async () => true) {
  let allowed = true;
  let route = '/';
  let enabled = false;
  const views = [];

  const tracker = createGooglePageTracker({
    readContext: () => ({
      allowed,
      metadata: metadata(route)
    }),

    checkEligibility: check,

    transport: {
      disable() {
        enabled = false;
      },

      enable() {
        enabled = true;
        return true;
      },

      pageView(data) {
        assert.equal(enabled, true);
        views.push(data.route);
        return true;
      }
    }
  });

  return {
    tracker,
    views,
    setAllowed: value => { allowed = value; },
    setRoute: value => { route = value; },
    isEnabled: () => enabled
  };
}

test('repeated synchronization does not duplicate views', async () => {
  const qa = setup();

  assert.equal(
    await qa.tracker.synchronize(),
    'recorded'
  );

  for (let i = 0; i < 5; i++) {
    assert.equal(
      await qa.tracker.synchronize(),
      'deduplicated'
    );
  }

  assert.deepEqual(qa.views, ['/']);
});

test('legitimate later navigation remains measurable', async () => {
  const qa = setup();

  await qa.tracker.synchronize();

  qa.setRoute('/games/spades');
  await qa.tracker.synchronize();

  qa.setRoute('/');
  await qa.tracker.synchronize();

  assert.deepEqual(
    qa.views,
    ['/', '/games/spades', '/']
  );
});

test('private navigation disables measurement', async () => {
  const qa = setup();

  await qa.tracker.synchronize();

  qa.setRoute('/admin/analytics');

  assert.equal(
    await qa.tracker.synchronize(),
    'blocked'
  );

  assert.equal(qa.isEnabled(), false);
  assert.deepEqual(qa.views, ['/']);
});

test('denied consent never performs eligibility requests', async () => {
  let requests = 0;

  const qa = setup(async () => {
    requests++;
    return true;
  });

  qa.setAllowed(false);

  assert.equal(
    await qa.tracker.synchronize(),
    'blocked'
  );

  assert.equal(requests, 0);
  assert.deepEqual(qa.views, []);
});

test('server exclusion prevents Google tracking', async () => {
  const qa = setup(async () => false);

  assert.equal(
    await qa.tracker.synchronize(),
    'excluded'
  );

  assert.equal(qa.isEnabled(), false);
  assert.deepEqual(qa.views, []);
});

test('withdrawal invalidates delayed eligibility', async () => {
  let resolve;

  const qa = setup(() =>
    new Promise(done => { resolve = done; })
  );

  const pending = qa.tracker.synchronize();

  qa.setAllowed(false);
  qa.tracker.stop();

  resolve(true);

  assert.equal(await pending, 'superseded');
  assert.equal(qa.isEnabled(), false);
  assert.deepEqual(qa.views, []);
});

test('navigation race cannot send a stale page view', async () => {
  const pending = [];

  const qa = setup(() =>
    new Promise(done => { pending.push(done); })
  );

  const first = qa.tracker.synchronize();

  qa.setRoute('/games/euchre');

  const second = qa.tracker.synchronize();

  pending[1](true);

  assert.equal(await second, 'recorded');

  pending[0](true);

  assert.equal(await first, 'superseded');

  assert.deepEqual(qa.views, ['/games/euchre']);
});
