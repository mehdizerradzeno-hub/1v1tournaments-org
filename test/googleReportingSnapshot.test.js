import assert from 'node:assert/strict';
import test from 'node:test';

import {
  GOOGLE_REPORTING_KEY,
  REPORTING_SITES,
  reportingPeriod,
  validateGoogleReportingSnapshot,
  saveGoogleReportingSnapshot,
  readGoogleReportingSnapshot,
} from '../netlify/functions/_google-reporting-snapshot.mjs';

const NOW = new Date('2026-12-07T12:10:00Z');

function identity(number = 5, attempt = 1) {
  return {
    runNumber: number,
    runAttempt: attempt,
    runId: 10000 + number,
    commit: 'a'.repeat(40),
    tokenDigest: (
      number.toString(16) +
      attempt.toString(16)
    ).padEnd(64, '0'),
  };
}

function snapshot() {
  return {
    version: 1,
    ...reportingPeriod(NOW),

    sites: Object.fromEntries(
      REPORTING_SITES.map(site => [
        site,
        {
          ga4: {
            timezone: 'America/New_York',
            limited: false,

            totals: {
              activeUsers: 5,
              newUsers: 3,
              sessions: 7,
              views: 12,
            },

            daily: [],
          },

          search: {
            totals: {
              clicks: 2,
              impressions: 20,
              ctr: 0.1,
              position: 5.2,
            },

            daily: [],
          },
        },
      ])
    ),
  };
}

function fixture() {
  let record = null;
  let revision = 0;

  const control = {
    writes: 0,
    conflicts: 0,
    fail: false,
  };

  const store = {
    async get(key, options) {
      assert.equal(key, GOOGLE_REPORTING_KEY);
      assert.equal(options.consistency, 'strong');

      return structuredClone(record);
    },

    async getWithMetadata(key, options) {
      const data = await this.get(key, options);

      return data
        ? { data, etag: String(revision) }
        : null;
    },

    async setJSON(key, value, options) {
      assert.equal(key, GOOGLE_REPORTING_KEY);

      if (control.fail) {
        throw new Error('Synthetic storage failure');
      }

      if (control.conflicts > 0) {
        control.conflicts--;
        return { modified: false };
      }

      if (record) {
        assert.equal(
          options.onlyIfMatch,
          String(revision)
        );
      } else {
        assert.equal(options.onlyIfNew, true);
      }

      record = structuredClone(value);
      revision++;
      control.writes++;

      return { modified: true };
    },
  };

  return {
    store,
    control,

    save(overrides = {}) {
      return saveGoogleReportingSnapshot({
        store,
        identity: identity(),
        snapshot: snapshot(),
        now: NOW,
        ...overrides,
      });
    },

    read(now = NOW) {
      return readGoogleReportingSnapshot({
        store,
        now,
      });
    },
  };
}

test('reporting period is exactly 30 calendar days', () => {
  assert.deepEqual(reportingPeriod(NOW), {
    startDate: '2026-11-05',
    endDate: '2026-12-04',
  });
});

test('accepts all six aggregate reports', () => {
  const input = snapshot();

  assert.deepEqual(
    validateGoogleReportingSnapshot(input, NOW),
    input
  );
});

const invalidCases = [
  ['wrong version', s => { s.version = 2; }],
  ['missing site', s => { delete s.sites.euchre; }],
  ['unknown site', s => { s.sites.other = {}; }],
  ['unexpected metadata', s => { s.email = 'private'; }],
  ['raw Google response', s => {
    s.sites.spades.ga4.raw = {};
  }],
  ['negative count', s => {
    s.sites.spades.ga4.totals.views = -1;
  }],
  ['numeric string', s => {
    s.sites.spades.ga4.totals.sessions = '5';
  }],
  ['nonfinite count', s => {
    s.sites.spades.ga4.totals.views = Infinity;
  }],
  ['invalid timezone', s => {
    s.sites.spades.ga4.timezone = 'not-a-timezone';
  }],
  ['invalid quality indicator', s => {
    s.sites.spades.ga4.limited = 'false';
  }],
  ['impossible click rate', s => {
    s.sites.spades.search.totals.ctr = 1.5;
  }],
  ['clicks exceed impressions', s => {
    s.sites.spades.search.totals.clicks = 21;
  }],
  ['invalid date', s => {
    s.endDate = '2026-11-31';
  }],
  ['incorrect reporting window', s => {
    s.startDate = '2026-11-01';
  }],
  ['future reporting window', s => {
    s.startDate = '2026-11-06';
    s.endDate = '2026-12-05';
  }],
  ['unexpected search query', s => {
    s.sites.spades.search.totals.query = 'private';
  }],
  ['duplicate daily dates', s => {
    const row = {
      date: s.startDate,
      ...s.sites.spades.ga4.totals,
    };

    s.sites.spades.ga4.daily = [row, row];
  }],
  ['daily date outside period', s => {
    s.sites.spades.ga4.daily = [{
      date: '2026-01-01',
      ...s.sites.spades.ga4.totals,
    }];
  }],
];

for (const [name, mutate] of invalidCases) {
  test(`rejects ${name}`, () => {
    const input = snapshot();

    mutate(input);

    assert.throws(() =>
      validateGoogleReportingSnapshot(input, NOW)
    );
  });
}

test('missing data remains null', () => {
  const input = snapshot();

  input.sites.euchre.search.totals = null;

  assert.equal(
    validateGoogleReportingSnapshot(input, NOW)
      .sites.euchre.search.totals,
    null
  );
});

test('empty storage is not reported as zero', async () => {
  assert.deepEqual(
    await fixture().read(),
    { status: 'missing', report: null }
  );
});

test('stores and reads a private aggregate snapshot', async () => {
  const f = fixture();

  assert.equal(
    (await f.save()).status,
    'accepted'
  );

  const result = await f.read();

  assert.equal(result.status, 'ready');
  assert.deepEqual(result.report, snapshot());

  assert.equal(result.identity, undefined);
  assert.equal(result.tokenDigest, undefined);
  assert.equal(f.control.writes, 1);
});

test('rejects token replay', async () => {
  const f = fixture();

  await f.save();

  assert.equal(
    (await f.save()).status,
    'replay'
  );

  assert.equal(f.control.writes, 1);
});

test('rejects duplicate run with newly issued token', async () => {
  const f = fixture();

  await f.save();

  assert.equal(
    (await f.save({
      identity: {
        ...identity(),
        tokenDigest: 'b'.repeat(64),
      },
    })).status,
    'replay'
  );
});

test('rejects older workflow runs', async () => {
  const f = fixture();

  await f.save();

  assert.equal(
    (await f.save({
      identity: identity(4),
    })).status,
    'stale'
  );
});

test('rejects conflicting workflow run identity', async () => {
  const f = fixture();

  await f.save();

  assert.equal(
    (await f.save({
      identity: {
        ...identity(),
        runId: 99999,
        tokenDigest: 'c'.repeat(64),
      },
    })).status,
    'conflict'
  );
});

test('accepts a newer workflow run', async () => {
  const f = fixture();

  await f.save();

  assert.equal(
    (await f.save({
      identity: identity(6),
    })).status,
    'accepted'
  );

  assert.equal(f.control.writes, 2);
});

test('accepts a newer attempt of the same run', async () => {
  const f = fixture();

  await f.save();

  assert.equal(
    (await f.save({
      identity: identity(5, 2),
    })).status,
    'accepted'
  );
});

test('conditional writes retry after conflicts', async () => {
  const f = fixture();

  f.control.conflicts = 2;

  assert.equal(
    (await f.save()).status,
    'accepted'
  );

  assert.equal(f.control.writes, 1);
});

test('persistent conflicts fail without overwriting', async () => {
  const f = fixture();

  f.control.conflicts = 10;

  await assert.rejects(f.save());

  assert.equal(f.control.writes, 0);
});

test('invalid replacement preserves last valid report', async () => {
  const f = fixture();

  await f.save();

  await assert.rejects(f.save({
    identity: identity(6),
    snapshot: {},
  }));

  assert.deepEqual(
    (await f.read()).report,
    snapshot()
  );
});

test('storage failure preserves last successful report', async () => {
  const f = fixture();

  await f.save();

  f.control.fail = true;

  await assert.rejects(f.save({
    identity: identity(6),
  }));

  assert.deepEqual(
    (await f.read()).report,
    snapshot()
  );
});

test('old snapshots are clearly marked stale', async () => {
  const f = fixture();

  await f.save();

  const result = await f.read(
    new Date('2026-12-10T12:10:00Z')
  );

  assert.equal(result.status, 'stale');
  assert.deepEqual(result.report, snapshot());
});
