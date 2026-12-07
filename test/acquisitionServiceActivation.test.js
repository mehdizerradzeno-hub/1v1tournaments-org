import assert from 'node:assert/strict';
import test from 'node:test';

import {
  processAcquisitionAction,
} from '../netlify/functions/_acquisition-service.mjs';

import {
  readAcquisitionReport,
} from '../netlify/functions/_acquisition-reader.mjs';

import {
  ACQUISITION_POLICY_VERSION,
} from '../src/lib/acquisitionAnalytics.js';

function fixture() {
  const records = new Map();
  let version = 0;

  const store = {
    async getWithMetadata(key) {
      return records.has(key)
        ? structuredClone(records.get(key))
        : null;
    },

    async setJSON(key, data, options) {
      const current = records.get(key);

      if (
        (options.onlyIfNew && current) ||
        (options.onlyIfMatch &&
          current?.etag !== options.onlyIfMatch)
      ) return { modified: false };

      records.set(key, {
        data: structuredClone(data),
        etag: String(++version),
      });

      return { modified: true };
    },

    async *list() {
      yield {
        blobs: [...records.keys()].map(key => ({
          key,
        })),
      };
    },
  };

  const now = new Date('2026-12-06T12:00:00Z');

  const secret =
    'synthetic-activation-secret-'.repeat(3);

  function send(action, fields = {}, overrides = {}) {
    return processAcquisitionAction({
      store,
      secret,
      internal: false,
      now,

      payload: {
        action,
        consent: 'granted',
        policyVersion: ACQUISITION_POLICY_VERSION,
        source: 'linkedin',
        ...fields,
      },

      ...overrides,
    });
  }

  function report(reportTime = now) {
    return readAcquisitionReport({
      store,
      days: 30,
      now: reportTime,
    });
  }

  return {
    records,
    now,
    send,
    report,

    record() {
      return [...records.values()][0]?.data;
    },
  };
}

test('service initialization reserves an uncounted identity', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  assert.equal(issued.status, 'initialized');
  assert.ok(issued.credential);
  assert.equal(f.record().status, 'pending');
  assert.deepEqual(f.record().visitDates, []);

  assert.equal(
    (await f.report()).totals.uniqueBrowsers,
    0
  );
});

test('service activation records the first confirmed visit', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const result = await f.send('visit', {
    credential: issued.credential,
  });

  assert.equal(result.status, 'recorded');
  assert.equal(f.record().status, 'active');

  assert.equal(
    (await f.report()).totals.uniqueBrowsers,
    1
  );
});

test('lost issuance responses do not inflate service reports', async () => {
  const f = fixture();

  await f.send('initialize');
  await f.send('initialize');

  const issued = await f.send('initialize');

  await f.send('visit', {
    credential: issued.credential,
  });

  assert.equal(f.records.size, 3);

  assert.equal(
    (await f.report()).totals.uniqueBrowsers,
    1
  );
});

test('repeated activation requests count only one visitor', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  await Promise.all(
    Array.from({ length: 5 }, () =>
      f.send('visit', {
        credential: issued.credential,
      })
    )
  );

  assert.equal(f.records.size, 1);
  assert.equal(f.record().visitDates.length, 1);

  assert.equal(
    (await f.report()).totals.uniqueBrowsers,
    1
  );
});

test('service withdrawal prevents pending identity activation', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const withdrawn = await f.send('withdraw', {
    credential: issued.credential,
    consent: 'denied',
  });

  assert.equal(withdrawn.status, 'withdrawn');

  const attempted = await f.send('visit', {
    credential: issued.credential,
  });

  assert.equal(attempted.status, 'inactive');

  assert.equal(
    (await f.report()).totals.uniqueBrowsers,
    0
  );
});

test('service withdrawal does not extend credential retention', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  await f.send('visit', {
    credential: issued.credential,
  });

  await f.send('withdraw', {
    credential: issued.credential,
  }, {
    now: new Date(f.now.getTime() + 86400000),
  });

  assert.equal(
    f.record().expiresAt,
    issued.expiresAt
  );
});

test('activation rechecks consent and internal classification', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const denied = await f.send('visit', {
    credential: issued.credential,
    consent: 'denied',
  });

  assert.equal(denied.status, 'excluded');

  const internal = await f.send('visit', {
    credential: issued.credential,
  }, {
    internal: true,
  });

  assert.equal(internal.status, 'excluded');
  assert.equal(f.record().status, 'pending');
});

test('activation rechecks server privacy restrictions', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const result = await f.send('visit', {
    credential: issued.credential,
  }, {
    privacyRestricted: true,
  });

  assert.equal(result.status, 'excluded');
  assert.equal(f.record().status, 'pending');
});


test('expired signed withdrawal credentials receive authoritative expiry acknowledgement', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const result = await f.send('withdraw', {
    credential: issued.credential,
  }, {
    now: new Date(issued.expiresAt),
  });

  assert.equal(
    result.status,
    'credential_expired'
  );

  assert.equal(
    f.record().status,
    'pending'
  );
});

test('expired credentials remain invalid for visitor activation', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const result = await f.send('visit', {
    credential: issued.credential,
  }, {
    now: new Date(issued.expiresAt),
  });

  assert.equal(
    result.status,
    'invalid_credential'
  );

  assert.equal(f.record().status, 'pending');
});

test('invalid signatures cannot receive authoritative expiry acknowledgement', async () => {
  const f = fixture();

  const issued = await f.send('initialize');

  const result = await f.send('withdraw', {
    credential: issued.credential + 'x',
  }, {
    now: new Date(issued.expiresAt),
  });

  assert.equal(
    result.status,
    'invalid_credential'
  );
});
