import assert from 'node:assert/strict';
import test from 'node:test';

import handler, {
  config,
  createAcquisitionRetentionHandler,
} from '../netlify/functions/acquisition-retention.mjs';

function fixture() {
  const stores = [];
  const requests = [];
  const rateRequests = [];

  const environment = {
    FIRST_PARTY_ACQUISITION_CLEANUP_ENABLED: '1',
    FIRST_PARTY_ACQUISITION_ENABLED: '0',
  };

  const now =
    new Date('2026-12-06T12:00:00Z');

  const control = {
    fail: false,
    rateFail: false,
    rateResult: {
      scanned: 4,
      deleted: 2,
      retained: 2,
      invalid: 0,
      complete: true,
    },
    result: {
      scanned: 8,
      deleted: 3,
      retained: 5,
      invalid: 0,
      complete: true,
    },
  };

  const endpoint =
    createAcquisitionRetentionHandler({
      environment,

      getStore(name) {
        stores.push(name);
        return {};
      },

      async cleanup(options) {
        requests.push(options);

        if (control.fail) {
          throw new Error(
            'private synthetic storage details'
          );
        }

        return control.result;
      },

      async cleanupRates(options) {
        rateRequests.push(options);

        if (control.rateFail) {
          throw new Error(
            'private synthetic rate details'
          );
        }

        return control.rateResult;
      },

      clock: () => now,
    });

  async function run() {
    const response = await endpoint();

    return {
      status: response.status,
      data: await response.json(),
    };
  }

  return {
    stores,
    requests,
    rateRequests,
    environment,
    control,
    now,
    run,
  };
}

test('retention exports a native scheduled handler', () => {
  assert.equal(typeof handler, 'function');
  assert.equal(config.schedule, '@daily');
});

test('cleanup defaults to disabled', async () => {
  const f = fixture();

  delete f.environment
    .FIRST_PARTY_ACQUISITION_CLEANUP_ENABLED;

  const result = await f.run();

  assert.equal(result.data.status, 'disabled');
  assert.equal(f.stores.length, 0);
  assert.equal(f.requests.length, 0);
});

test('cleanup remains available when collection is disabled', async () => {
  const f = fixture();

  const result = await f.run();

  assert.equal(result.status, 200);
  assert.equal(result.data.status, 'completed');

  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].now, f.now);
});

test('cleanup only opens the two acquisition stores', async () => {
  const f = fixture();

  await f.run();

  assert.deepEqual(f.stores, [
    'site-acquisition-analytics',
    'site-acquisition-rate-limits',
  ]);
});

test('cleanup returns aggregate operational counts', async () => {
  const f = fixture();

  const result = await f.run();

  assert.equal(result.data.visitors.scanned, 8);
  assert.equal(result.data.visitors.deleted, 3);
  assert.equal(result.data.visitors.retained, 5);
  assert.equal(result.data.visitors.invalid, 0);
  assert.equal(result.data.visitors.complete, true);
});

test('incomplete cleanup requires operational attention', async () => {
  const f = fixture();

  f.control.result.complete = false;

  const result = await f.run();

  assert.equal(result.status, 503);
  assert.equal(
    result.data.status,
    'attention_required'
  );
});

test('invalid records require operational attention', async () => {
  const f = fixture();

  f.control.result.invalid = 1;

  const result = await f.run();

  assert.equal(result.status, 503);
  assert.equal(
    result.data.status,
    'attention_required'
  );
});

test('cleanup failure does not expose private storage details', async () => {
  const f = fixture();

  f.control.fail = true;

  const result = await f.run();

  assert.equal(result.status, 503);
  assert.equal(result.data.status, 'unavailable');

  assert.ok(
    !JSON.stringify(result.data).includes(
      'private synthetic'
    )
  );
});


test('scheduled cleanup removes expired issuance counters', async () => {
  const f = fixture();

  const result = await f.run();

  assert.equal(result.status, 200);
  assert.equal(f.rateRequests.length, 1);
  assert.equal(f.rateRequests[0].now, f.now);

  assert.equal(
    result.data.issuanceCounters.deleted,
    2
  );

  assert.equal(
    result.data.issuanceCounters.status,
    'completed'
  );
});

test('visitor cleanup failure does not prevent counter cleanup', async () => {
  const f = fixture();
  f.control.fail = true;

  const result = await f.run();

  assert.equal(result.status, 503);

  assert.equal(
    result.data.visitors.status,
    'unavailable'
  );

  assert.equal(
    result.data.issuanceCounters.status,
    'completed'
  );

  assert.equal(f.rateRequests.length, 1);
});

test('counter cleanup failure preserves visitor cleanup results', async () => {
  const f = fixture();
  f.control.rateFail = true;

  const result = await f.run();

  assert.equal(result.status, 503);

  assert.equal(
    result.data.visitors.status,
    'completed'
  );

  assert.equal(
    result.data.issuanceCounters.status,
    'unavailable'
  );

  assert.ok(!JSON.stringify(result.data)
    .includes('private synthetic rate details'));
});

test('incomplete counter cleanup requires attention', async () => {
  const f = fixture();
  f.control.rateResult.complete = false;

  const result = await f.run();

  assert.equal(result.status, 503);

  assert.equal(
    result.data.status,
    'attention_required'
  );
});

test('disabled retention performs neither cleanup operation', async () => {
  const f = fixture();

  f.environment
    .FIRST_PARTY_ACQUISITION_CLEANUP_ENABLED = '0';

  await f.run();

  assert.equal(f.requests.length, 0);
  assert.equal(f.rateRequests.length, 0);
  assert.equal(f.stores.length, 0);
});
