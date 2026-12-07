import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAcquisitionClient,
} from '../src/lib/acquisitionClient.js';

import {
  changeAcquisitionConsent,
  getAcquisitionCredential,
  getPendingAcquisitionWithdrawal,
  readAcquisitionState,
} from '../src/lib/acquisitionCredentialStorage.js';

function fixture(overrides = {}) {
  const records = new Map();
  const requests = [];
  const now = 1800000000000;

  const storage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  };

  const navigatorValue = {};

  const options = {
    storage,
    now,
    navigatorValue,
  };

  const credential = {
    credential: 'synthetic.payload',
    expiresAt: now + 86400000,
  };

  const control = {
    offline: false,
    internal: false,
  };

  const client = createAcquisitionClient({
    storage,
    navigatorValue,
    clock: () => now,
    lockManager: {
      request: async (name, options, operation) =>
        operation(),
    },

    locationValue: {
      origin: 'https://1v1tournaments.org',
      href: 'https://1v1tournaments.org/?utm_source=linkedin',
    },

    documentValue: {
      referrer: 'https://private.example/path',
    },

    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);

      requests.push({ url, init, payload });

      if (control.offline) {
        throw new Error('Synthetic network failure');
      }

      if (payload.action === 'withdraw') {
        return Response.json({
          status: 'withdrawn',
        });
      }

      if (control.internal) {
        return Response.json({
          status: 'excluded',
          internal: true,
        });
      }

      if (payload.action === 'initialize') {
        return Response.json({
          status: 'initialized',
          ...credential,
        });
      }

      return Response.json({
        status: 'recorded',
      });
    },

    ...overrides,
  });

  return {
    client,
    options,
    credential,
    requests,
    control,
    navigatorValue,

    grant() {
      changeAcquisitionConsent('granted', options);
    },

    deny() {
      changeAcquisitionConsent('denied', options);
    },
  };
}

test('undecided consent creates no network requests', async () => {
  const f = fixture();

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'excluded');
  assert.equal(f.requests.length, 0);
});

test('granted consent initializes a server credential', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'recorded');

  assert.deepEqual(
    getAcquisitionCredential(f.options),
    f.credential
  );
});

test('returning visits reuse existing credentials', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();
  await f.client.trackVisit();

  assert.deepEqual(
    f.requests.map(r => r.payload.action),
    ['initialize', 'visit', 'visit']
  );

  assert.equal(
    f.requests[1].payload.credential,
    f.credential.credential
  );
});

test('concurrent calls share one initialization request', async () => {
  const f = fixture();
  f.grant();

  await Promise.all([
    f.client.trackVisit(),
    f.client.trackVisit(),
    f.client.trackVisit(),
  ]);

  assert.equal(f.requests.length, 2);
  assert.deepEqual(
    f.requests.map(r => r.payload.action),
    ['initialize', 'visit']
  );
});

test('request payloads contain only classified attribution', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();

  const request = f.requests[0];

  assert.equal(request.payload.source, 'linkedin');

  assert.ok(!request.init.body.includes(
    'private.example'
  ));

  assert.ok(!request.init.body.includes(
    'utm_source'
  ));
});

test('requests use same-origin credentials and no referrer', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();

  assert.equal(
    f.requests[0].init.credentials,
    'same-origin'
  );

  assert.equal(
    f.requests[0].init.referrerPolicy,
    'no-referrer'
  );
});

test('withdrawal delivers and clears pending credentials', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();
  f.deny();

  const result =
    await f.client.deliverWithdrawal();

  assert.equal(result.status, 'withdrawn');

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('offline withdrawal preserves deletion credentials', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();
  f.deny();

  f.control.offline = true;

  const result =
    await f.client.deliverWithdrawal();

  assert.equal(result.status, 'withdrawal_pending');

  assert.deepEqual(
    getPendingAcquisitionWithdrawal(f.options),
    f.credential
  );
});

test('withdrawal retries successfully when connectivity returns', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();
  f.deny();

  f.control.offline = true;
  await f.client.deliverWithdrawal();

  f.control.offline = false;
  await f.client.trackVisit();

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('privacy signals trigger withdrawal rather than another visit', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();

  f.navigatorValue.globalPrivacyControl = true;

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'excluded');

  assert.deepEqual(
    f.requests.map(r => r.payload.action),
    ['initialize', 'visit', 'withdraw']
  );
});

test('server-confirmed internal browsers remove existing acquisition history', async () => {
  const f = fixture();
  f.grant();

  await f.client.trackVisit();

  f.control.internal = true;

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'internal_excluded');

  assert.equal(
    readAcquisitionState(f.options).internal,
    true
  );

  assert.deepEqual(
    f.requests.map(r => r.payload.action),
    ['initialize', 'visit', 'visit', 'withdraw']
  );
});

test('network failures do not fabricate successful collection', async () => {
  const f = fixture();
  f.grant();

  f.control.offline = true;

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'unavailable');

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('unapproved website origins cannot send acquisition requests', async () => {
  const f = fixture({
    locationValue: {
      origin: 'https://untrusted.example',
    },
  });

  f.grant();

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'unavailable');
  assert.equal(f.requests.length, 0);
});


test('credential persistence precedes visitor activation', async () => {
  let f;

  f = fixture({
    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);

      if (payload.action === 'initialize') {
        assert.equal(
          getAcquisitionCredential(f.options),
          null
        );

        return Response.json({
          status: 'initialized',
          ...f.credential,
        });
      }

      assert.equal(payload.action, 'visit');

      assert.deepEqual(
        getAcquisitionCredential(f.options),
        f.credential
      );

      return Response.json({
        status: 'recorded',
      });
    },
  });

  f.grant();

  assert.equal(
    (await f.client.trackVisit()).status,
    'recorded'
  );
});

test('failed activation retains the credential for a safe retry', async () => {
  let f;
  let initialized = 0;
  let visits = 0;

  f = fixture({
    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);

      if (payload.action === 'initialize') {
        initialized++;

        return Response.json({
          status: 'initialized',
          ...f.credential,
        });
      }

      visits++;

      if (visits === 1) {
        throw new Error('Synthetic lost activation response');
      }

      return Response.json({
        status: 'recorded',
      });
    },
  });

  f.grant();

  assert.equal(
    (await f.client.trackVisit()).status,
    'unavailable'
  );

  assert.deepEqual(
    getAcquisitionCredential(f.options),
    f.credential
  );

  assert.equal(
    (await f.client.trackVisit()).status,
    'recorded'
  );

  assert.equal(initialized, 1);
  assert.equal(visits, 2);
});

test('consent withdrawal during issuance prevents activation', async () => {
  let f;
  const actions = [];

  f = fixture({
    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);
      actions.push(payload.action);

      if (payload.action === 'initialize') {
        f.deny();

        return Response.json({
          status: 'initialized',
          ...f.credential,
        });
      }

      assert.equal(payload.action, 'withdraw');

      return Response.json({
        status: 'withdrawn',
      });
    },
  });

  f.grant();

  const result = await f.client.trackVisit();

  assert.equal(
    result.status,
    'initialization_cancelled'
  );

  assert.deepEqual(
    actions,
    ['initialize', 'withdraw']
  );

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});


test('consent controller grants consent and activates a visitor', async () => {
  const f = fixture();

  const result =
    await f.client.updateConsent('granted');

  assert.equal(result.status, 'consent_granted');
  assert.equal(result.collection, 'recorded');

  assert.equal(
    readAcquisitionState(f.options).consent,
    'granted'
  );

  assert.ok(
    getAcquisitionCredential(f.options)
  );

  assert.deepEqual(
    f.requests.map(r => r.payload.action),
    ['initialize', 'visit']
  );
});

test('consent controller denies consent and withdraws history', async () => {
  const f = fixture();

  await f.client.updateConsent('granted');

  const result =
    await f.client.updateConsent('denied');

  assert.equal(result.status, 'consent_denied');
  assert.equal(result.withdrawal, 'withdrawn');

  assert.equal(
    readAcquisitionState(f.options).consent,
    'denied'
  );

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('consent denial remains durable while offline', async () => {
  const f = fixture();

  await f.client.updateConsent('granted');

  f.control.offline = true;

  const result =
    await f.client.updateConsent('denied');

  assert.equal(result.status, 'consent_denied');

  assert.equal(
    result.withdrawal,
    'withdrawal_pending'
  );

  assert.equal(
    readAcquisitionState(f.options).consent,
    'denied'
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );
});

test('privacy restrictions prevent enabling consent', async () => {
  const f = fixture();

  f.navigatorValue.globalPrivacyControl = true;

  const result =
    await f.client.updateConsent('granted');

  assert.equal(result.status, 'privacy_restricted');
  assert.equal(f.requests.length, 0);

  assert.equal(
    readAcquisitionState(f.options).consent,
    'undecided'
  );
});

test('internal browsers cannot enable collection through consent controls', async () => {
  const f = fixture();

  f.control.internal = true;

  await f.client.updateConsent('granted');

  const before = f.requests.length;

  const result =
    await f.client.updateConsent('granted');

  assert.equal(result.status, 'internal_excluded');
  assert.equal(f.requests.length, before);
});

test('invalid consent choices cannot modify browser state', async () => {
  const f = fixture();

  const result =
    await f.client.updateConsent('invalid');

  assert.equal(result.status, 'invalid_consent');
  assert.equal(f.requests.length, 0);

  assert.equal(
    readAcquisitionState(f.options).consent,
    'undecided'
  );
});

test('stalled network requests release the acquisition lifecycle', async () => {
  const f = fixture({
    requestTimeoutMs: 10,

    fetchValue: async (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => reject(new Error('Synthetic timeout')),
          { once: true }
        );
      }),
  });

  f.grant();

  const result = await f.client.trackVisit();

  assert.equal(result.status, 'unavailable');

  const denied =
    await f.client.updateConsent('denied');

  assert.equal(denied.status, 'consent_denied');

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});
