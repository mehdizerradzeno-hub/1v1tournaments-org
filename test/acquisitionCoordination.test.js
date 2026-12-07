import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAcquisitionClient,
} from '../src/lib/acquisitionClient.js';

import {
  changeAcquisitionConsent,
  readAcquisitionState,
  getAcquisitionCredential,
  getPendingAcquisitionWithdrawal,
} from '../src/lib/acquisitionCredentialStorage.js';

function fixture() {
  const records = new Map();
  const requests = [];
  const locks = [];
  const now = 1800000000000;

  let tail = Promise.resolve();
  let issued = 0;

  const storage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  };

  const options = {
    storage,
    navigatorValue: {},
    now,
  };

  const lockManager = {
    request(name, settings, operation) {
      assert.equal(settings.mode, 'exclusive');
      locks.push(name);

      const task = tail.then(operation);

      tail = task.catch(() => {});

      return task;
    },
  };

  const clientOptions = {
    storage,
    navigatorValue: {},
    lockManager,
    clock: () => now,

    locationValue: {
      origin: 'https://1v1tournaments.org',
      href: 'https://1v1tournaments.org/',
    },

    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);

      requests.push(payload);

      if (payload.action === 'initialize') {
        issued++;

        await new Promise(resolve =>
          setTimeout(resolve, 5)
        );

        return Response.json({
          status: 'initialized',
          credential: `synthetic${issued}.payload`,
          expiresAt: now + 86400000,
        });
      }

      if (payload.action === 'withdraw') {
        return Response.json({
          status: 'withdrawn',
        });
      }

      return Response.json({
        status: 'recorded',
      });
    },
  };

  return {
    options,
    clientOptions,
    requests,
    locks,
    issued: () => issued,

    grant() {
      return changeAcquisitionConsent(
        'granted', options
      );
    },

    deny() {
      return changeAcquisitionConsent(
        'denied', options
      );
    },

    client(overrides = {}) {
      return createAcquisitionClient({
        ...clientOptions,
        ...overrides,
      });
    },
  };
}

test('independent browser tabs share one initialization', async () => {
  const f = fixture();
  f.grant();

  const tabs = Array.from(
    { length: 5 },
    () => f.client()
  );

  await Promise.all(
    tabs.map(tab => tab.trackVisit())
  );

  assert.equal(f.issued(), 1);

  assert.equal(
    f.requests.filter(
      item => item.action === 'initialize'
    ).length,
    1
  );

  assert.equal(
    f.requests.filter(
      item => item.action === 'visit'
    ).length,
    5
  );
});

test('all tabs use the same persisted credential', async () => {
  const f = fixture();
  f.grant();

  await Promise.all([
    f.client().trackVisit(),
    f.client().trackVisit(),
  ]);

  const credential =
    getAcquisitionCredential(f.options);

  assert.equal(
    f.requests[1].credential,
    credential.credential
  );
});

test('initialization and withdrawal use the same lock', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  f.deny();

  await f.client().deliverWithdrawal();

  assert.deepEqual(
    [...new Set(f.locks)],
    ['1v1-acquisition-lifecycle-v2']
  );

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );
});

test('concurrent withdrawal requests do not duplicate delivery', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  f.deny();

  await Promise.all([
    f.client().deliverWithdrawal(),
    f.client().deliverWithdrawal(),
    f.client().deliverWithdrawal(),
  ]);

  assert.equal(
    f.requests.filter(
      item => item.action === 'withdraw'
    ).length,
    1
  );
});

test('missing browser locks fail closed', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    lockManager: null,
  }).trackVisit();

  assert.equal(
    result.status,
    'coordination_unavailable'
  );

  assert.equal(f.requests.length, 0);
});

test('lock failures cannot initialize identities', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    lockManager: {
      async request() {
        throw new Error('Synthetic lock failure');
      },
    },
  }).trackVisit();

  assert.equal(
    result.status,
    'coordination_unavailable'
  );

  assert.equal(f.requests.length, 0);
});

test('queued tabs recheck consent before collecting', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  const waiting = f.client().trackVisit();

  f.deny();

  await waiting;

  assert.deepEqual(
    f.requests.map(item => item.action),
    ['initialize', 'visit', 'withdraw']
  );
});


test('withdrawal remains available without browser locks', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    lockManager: null,
  }).deliverWithdrawal();

  assert.equal(result.status, 'withdrawn');

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );

  assert.deepEqual(
    f.requests.map(item => item.action),
    ['initialize', 'visit', 'withdraw']
  );
});

test('withdrawal survives browser lock failures', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    lockManager: {
      async request() {
        throw new Error('Synthetic lock failure');
      },
    },
  }).deliverWithdrawal();

  assert.equal(result.status, 'withdrawn');

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );
});

test('expired pending credentials no longer block consent', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  const credential =
    getAcquisitionCredential(f.options);

  f.deny();

  const result = await f.client({
    clock: () => credential.expiresAt,
    fetchValue: async () => Response.json({
      status: 'credential_expired',
    }),
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'credential_expired'
  );

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );

  assert.equal(f.requests.length, 2);
});

test('expired credentials are not reported as confirmed deletion', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  const credential =
    getAcquisitionCredential(f.options);

  f.deny();

  const result = await f.client({
    clock: () => credential.expiresAt + 1000,
    fetchValue: async () => Response.json({
      status: 'credential_expired',
    }),
  }).deliverWithdrawal();

  assert.notEqual(result.status, 'withdrawn');
  assert.equal(result.status, 'credential_expired');
});

test('unexpired credentials remain pending on network failure', async () => {
  const f = fixture();
  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    lockManager: null,

    fetchValue: async () => {
      throw new Error('Synthetic offline browser');
    },
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'withdrawal_pending'
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );
});


test('newer denial supersedes an older queued consent grant', async () => {
  const f = fixture();

  const grant = f.client()
    .updateConsent('granted');

  const denial = f.client()
    .updateConsent('denied');

  const [granted, denied] =
    await Promise.all([grant, denial]);

  assert.equal(
    granted.status,
    'consent_superseded'
  );

  assert.equal(
    denied.status,
    'consent_denied'
  );

  assert.equal(
    readAcquisitionState(f.options).consent,
    'denied'
  );

  assert.equal(f.requests.length, 0);
});

test('repeated denial invalidates queued consent grants', async () => {
  const f = fixture();

  f.deny();

  const grant = f.client()
    .updateConsent('granted');

  f.deny();

  const result = await grant;

  assert.equal(
    result.status,
    'consent_superseded'
  );

  assert.equal(
    readAcquisitionState(f.options).consent,
    'denied'
  );

  assert.equal(f.requests.length, 0);
});

test('a fresh explicit grant after denial remains possible', async () => {
  const f = fixture();

  await f.client().updateConsent('denied');

  const result = await f.client()
    .updateConsent('granted');

  assert.equal(result.status, 'consent_granted');
  assert.equal(result.collection, 'recorded');

  assert.ok(
    getAcquisitionCredential(f.options)
  );
});

test('consent revisions persist across independent clients', async () => {
  const f = fixture();

  const before =
    readAcquisitionState(f.options)
      .consentRevision;

  await f.client().updateConsent('denied');

  const denied =
    readAcquisitionState(f.options)
      .consentRevision;

  await f.client().updateConsent('granted');

  const granted =
    readAcquisitionState(f.options)
      .consentRevision;

  assert.equal(denied, before + 1);
  assert.equal(granted, denied + 1);
});

test('denial and renewed consent invalidate an outstanding issuance', async () => {
  const f = fixture();

  f.grant();

  const actions = [];

  const client = f.client({
    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);

      actions.push(payload.action);

      if (payload.action === 'initialize') {
        f.deny();
        f.grant();

        return Response.json({
          status: 'initialized',
          credential: 'stale.payload',
          expiresAt: f.options.now + 86400000,
        });
      }

      assert.equal(payload.action, 'withdraw');

      return Response.json({
        status: 'withdrawn',
      });
    },
  });

  const result = await client.trackVisit();

  assert.equal(
    result.status,
    'initialization_cancelled'
  );

  assert.deepEqual(actions, [
    'initialize',
    'withdraw',
  ]);

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('denial during activation prevents stale grant confirmation', async () => {
  const f = fixture();

  const actions = [];

  const client = f.client({
    fetchValue: async (url, init) => {
      const payload = JSON.parse(init.body);

      actions.push(payload.action);

      if (payload.action === 'initialize') {
        return Response.json({
          status: 'initialized',
          credential: 'activation.payload',
          expiresAt: f.options.now + 86400000,
        });
      }

      if (payload.action === 'visit') {
        f.deny();

        return Response.json({
          status: 'recorded',
        });
      }

      return Response.json({
        status: 'withdrawn',
      });
    },
  });

  const result =
    await client.updateConsent('granted');

  assert.equal(
    result.status,
    'consent_superseded'
  );

  assert.equal(
    readAcquisitionState(f.options).consent,
    'denied'
  );

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );

  await client.deliverWithdrawal();

  assert.deepEqual(actions, [
    'initialize',
    'visit',
    'withdraw',
  ]);
});


test('null server responses fail closed', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    fetchValue: async () => Response.json(null),
  }).trackVisit();

  assert.equal(result.status, 'unavailable');

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('array server responses fail closed', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    fetchValue: async () => Response.json([]),
  }).trackVisit();

  assert.equal(result.status, 'unavailable');
});

test('malformed issuance credentials cannot be persisted', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'initialized',
      credential: 'invalid-token',
      expiresAt: f.options.now + 86400000,
    }),
  }).trackVisit();

  assert.equal(result.status, 'unavailable');

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('initialization cannot falsely report a recorded visit', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'recorded',
    }),
  }).trackVisit();

  assert.equal(result.status, 'unavailable');
});

test('HTTP errors cannot confirm successful initialization', async () => {
  const f = fixture();
  f.grant();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'initialized',
      credential: 'synthetic.payload',
      expiresAt: f.options.now + 86400000,
    }, {
      status: 503,
    }),
  }).trackVisit();

  assert.equal(result.status, 'unavailable');

  assert.equal(
    getAcquisitionCredential(f.options),
    null
  );
});

test('HTTP errors cannot acknowledge successful withdrawal', async () => {
  const f = fixture();

  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'withdrawn',
    }, {
      status: 503,
    }),
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'withdrawal_pending'
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );
});

test('unexpected successful withdrawal responses retain deletion credentials', async () => {
  const f = fixture();

  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'recorded',
    }),
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'withdrawal_pending'
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );
});


test('incorrect browser clocks cannot discard pending withdrawals', async () => {
  const f = fixture();

  f.grant();

  await f.client().trackVisit();

  const credential =
    getAcquisitionCredential(f.options);

  f.deny();

  const result = await f.client({
    clock: () =>
      credential.expiresAt + 86400000,

    fetchValue: async () => {
      throw new Error('Synthetic offline browser');
    },
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'withdrawal_pending'
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );
});

test('server expiry acknowledgement clears pending credentials without claiming deletion', async () => {
  const f = fixture();

  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'credential_expired',
    }),
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'credential_expired'
  );

  assert.equal(
    getPendingAcquisitionWithdrawal(f.options),
    null
  );
});

test('HTTP failures cannot acknowledge credential expiration', async () => {
  const f = fixture();

  f.grant();

  await f.client().trackVisit();

  f.deny();

  const result = await f.client({
    fetchValue: async () => Response.json({
      status: 'credential_expired',
    }, {
      status: 503,
    }),
  }).deliverWithdrawal();

  assert.equal(
    result.status,
    'withdrawal_pending'
  );

  assert.ok(
    getPendingAcquisitionWithdrawal(f.options)
  );
});
