import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createGoogleTagTransport
} from '../src/lib/googleAnalyticsTransport.js';

import {
  createGooglePageTracker
} from '../src/lib/googleAnalyticsTracker.js';

const measurementId = 'G-LEDYVE5RVG';

const disableKey = `ga-disable-${measurementId}`;

const metadata = {
  route: '/',
  page_location: 'https://1v1tournaments.org/',
  page_title: 'Home',
  page_referrer: '',
  acquisition_source: 'direct_unknown'
};

function setup() {
  const windowValue = {};
  const scripts = [];

  const documentValue = {
    querySelector: () => null,

    createElement() {
      return {
        remove() {
          this.removed = true;
        }
      };
    },

    head: {
      appendChild(script) {
        scripts.push(script);
      }
    }
  };

  const transport = createGoogleTagTransport({
    measurementId,
    windowValue,
    documentValue,
    loadTimeoutMs: 1000
  });

  function commands() {
    return (windowValue.dataLayer || [])
      .map(command => Array.from(command));
  }

  return {
    transport,
    scripts,
    windowValue,
    commands
  };
}

async function prepare(qa) {
  const pending = qa.transport.prepare();
  qa.scripts[0].onload();
  assert.equal(await pending, true);
}

test('constructing the transport sends no Google requests', () => {
  const qa = setup();

  assert.equal(qa.scripts.length, 0);
  assert.equal(qa.windowValue[disableKey], true);
  assert.deepEqual(qa.commands(), []);
});

test('tag initialization defaults to denied consent', async () => {
  const qa = setup();

  await prepare(qa);

  assert.equal(qa.windowValue[disableKey], true);

  assert.equal(
    qa.scripts[0].referrerPolicy,
    'no-referrer'
  );

  assert.equal(
    qa.scripts[0].src,
    'https://www.googletagmanager.com/gtag/js?id=' +
      measurementId
  );

  assert.deepEqual(qa.commands(), [
    [
      'consent',
      'default',
      {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied'
      }
    ],
    [
      'set',
      {
        cookie_prefix: 'hubga',
        cookie_domain: '1v1tournaments.org',
        cookie_path: '/',
        cookie_flags: 'Secure;SameSite=Lax',
        cookie_expires: 90 * 24 * 60 * 60,
        cookie_update: false,
        send_page_view: false,
        allow_google_signals: false,
        allow_ad_personalization_signals: false
      }
    ]
  ]);
});

test('repeated preparation loads the tag only once', async () => {
  const qa = setup();

  const first = qa.transport.prepare();
  const second = qa.transport.prepare();

  assert.equal(qa.scripts.length, 1);

  qa.scripts[0].onload();

  assert.equal(await first, true);
  assert.equal(await second, true);

  assert.equal(await qa.transport.prepare(), true);
  assert.equal(qa.scripts.length, 1);
});

test('configuration disables automatic views and ads', async () => {
  const qa = setup();

  await prepare(qa);

  assert.equal(
    qa.transport.enable(metadata),
    true
  );

  const config = qa.commands().find(
    command => command[0] === 'config'
  );

  assert.equal(config[1], measurementId);
  assert.equal(config[2].send_page_view, false);
  assert.equal(config[2].allow_google_signals, false);
  assert.equal(
    config[2].allow_ad_personalization_signals,
    false
  );

  const update = qa.commands().find(
    command =>
      command[0] === 'consent' &&
      command[1] === 'update'
  );

  assert.equal(update[2].analytics_storage, 'granted');
  assert.equal(update[2].ad_storage, 'denied');
  assert.equal(update[2].ad_user_data, 'denied');
  assert.equal(update[2].ad_personalization, 'denied');

  assert.equal(
    qa.commands().filter(c => c[0] === 'event').length,
    0
  );
});

test('manual page views contain only selected metadata', async () => {
  const qa = setup();

  await prepare(qa);
  qa.transport.enable(metadata);

  assert.equal(
    qa.transport.pageView({
      ...metadata,
      email: 'secret@example.invalid',
      token: 'private-token',
      accountId: 'private-id'
    }),
    true
  );

  const event = qa.commands().find(
    command => command[0] === 'event'
  );

  assert.equal(event[1], 'page_view');
  assert.equal(event[2].send_to, measurementId);

  assert.equal(event[2].email, undefined);
  assert.equal(event[2].token, undefined);
  assert.equal(event[2].accountId, undefined);
});

test('pausing prevents further manual events', async () => {
  const qa = setup();

  await prepare(qa);
  qa.transport.enable(metadata);

  qa.transport.disable();

  assert.equal(qa.windowValue[disableKey], true);
  assert.equal(qa.transport.pageView(metadata), false);
});

test('navigation updates configuration without automatic views', async () => {
  const qa = setup();

  await prepare(qa);

  qa.transport.enable(metadata);
  qa.transport.pageView(metadata);

  qa.transport.disable();

  qa.transport.enable({
    ...metadata,
    route: '/games/spades',
    page_location:
      'https://1v1tournaments.org/games/spades',
    page_title: 'Spades'
  });

  const configs = qa.commands().filter(
    c => c[0] === 'config'
  );

  assert.equal(configs.length, 2);
  assert.equal(configs[1][2].update, true);
  assert.equal(configs[1][2].send_page_view, false);

  assert.equal(
    configs[1][2].page_location,
    'https://1v1tournaments.org/games/spades'
  );

  assert.equal(
    configs[1][2].cookie_prefix,
    'hubga'
  );
});

test('failed tag loading stays disabled', async () => {
  const qa = setup();

  const pending = qa.transport.prepare();

  qa.scripts[0].onerror();

  assert.equal(await pending, false);
  assert.equal(qa.scripts[0].removed, true);

  assert.equal(
    qa.transport.enable(metadata),
    false
  );

  assert.equal(qa.windowValue[disableKey], true);
});

test('withdrawal during loading cannot configure the tag', async () => {
  const qa = setup();

  let allowed = true;

  const tracker = createGooglePageTracker({
    readContext: () => ({ allowed, metadata }),
    checkEligibility: async () => true,
    transport: qa.transport
  });

  const pending = tracker.synchronize();

  await Promise.resolve();

  assert.equal(qa.scripts.length, 1);

  allowed = false;
  tracker.stop();

  qa.scripts[0].onload();

  assert.equal(await pending, 'superseded');
  assert.equal(qa.windowValue[disableKey], true);

  assert.equal(
    qa.commands().filter(c => c[0] === 'config').length,
    0
  );

  assert.equal(
    qa.commands().filter(c => c[0] === 'event').length,
    0
  );
});

test('denied consent never loads the tag', async () => {
  const qa = setup();

  const tracker = createGooglePageTracker({
    readContext: () => ({
      allowed: false,
      metadata
    }),

    transport: qa.transport
  });

  assert.equal(
    await tracker.synchronize(),
    'blocked'
  );

  assert.equal(qa.scripts.length, 0);
});
