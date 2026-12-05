
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  reportingDatabaseConfig,
  readConfiguredPlayerActivity,
} from '../netlify/functions/_player-analytics-database.mjs';

const now = new Date('2026-12-04T20:00:00Z');

const environment = {
  FIRST_PARTY_ANALYTICS_GAME_REPORTING_ENABLED: '1',

  SPADES_ANALYTICS_REPORTING_DATABASE_URL:
    'postgresql://reader:fixture@spades.invalid/spades?sslmode=require',

  EUCHRE_ANALYTICS_REPORTING_DATABASE_URL:
    'postgresql://reader:fixture@euchre.invalid/euchre?sslmode=require',
};

function fixture(failDatabase = null) {
  const calls = [];

  return {
    calls,

    createClient(config) {
      const db = config.database;

      return {
        async connect() {
          calls.push([db, 'connect']);

          if (db === failDatabase) {
            throw new Error('private connection error');
          }
        },

        async query(sql) {
          if (sql === 'BEGIN READ ONLY' || sql === 'COMMIT') {
            calls.push([db, sql]);
            return { rows: [] };
          }

          assert.match(sql, /reportable_events/);

          calls.push([db, 'report']);

          return {
            rows: [
              {
                subject_key: 'shared-player',
                last_activity_date: '2026-12-04',
              },
              {
                subject_key: db + '-player',
                last_activity_date: '2026-12-04',
              },
            ],
          };
        },

        async end() {
          calls.push([db, 'end']);
        },
      };
    },
  };
}

test('reporting requires verified TLS', () => {
  const config = reportingDatabaseConfig(
    environment.SPADES_ANALYTICS_REPORTING_DATABASE_URL
  );

  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(config.connectionTimeoutMillis, 3000);
  assert.equal(config.statement_timeout, 5000);
  assert.equal(config.query_timeout, 6500);
});

test('insecure connection options are rejected', () => {
  for (const option of [
    'sslmode=disable',
    'sslmode=prefer',
    'sslmode=no-verify',
    'sslcert=unexpected',
    'options=unexpected',
  ]) {
    assert.throws(() => reportingDatabaseConfig(
      'postgresql://reader:fixture@db.invalid/game?' + option
    ));
  }
});

test('incomplete connection configuration is rejected', () => {
  for (const value of [
    undefined,
    'https://example.invalid',
    'postgresql://reader@db.invalid/game',
  ]) {
    assert.throws(() => reportingDatabaseConfig(value));
  }
});

test('disabled reporting creates no database clients', async () => {
  const result = await readConfiguredPlayerActivity({
    environment: {},
    createClient() {
      assert.fail('Unexpected database connection');
    },
  });

  assert.equal(result.status, 'not_connected');
  assert.equal(result.combined, null);
});

test('missing database configuration is unavailable', async () => {
  const result = await readConfiguredPlayerActivity({
    environment: {
      FIRST_PARTY_ANALYTICS_GAME_REPORTING_ENABLED: '1',
    },

    createClient() {
      assert.fail('Unexpected database connection');
    },
  });

  assert.equal(result.status, 'unavailable');
  assert.equal(result.combined, null);
});

test('both reports run inside read-only transactions', async () => {
  const db = fixture();

  const result = await readConfiguredPlayerActivity({
    environment,
    now,
    createClient: db.createClient,
  });

  assert.equal(result.status, 'recorded_activity');
  assert.equal(result.spades.dau, 2);
  assert.equal(result.euchre.dau, 2);
  assert.equal(result.combined.dau, 3);
  assert.equal(result.historicalCoverageVerified, false);

  for (const game of ['spades', 'euchre']) {
    assert.deepEqual(
      db.calls
        .filter(([name]) => name === game)
        .map(([, action]) => action),

      [
        'connect',
        'BEGIN READ ONLY',
        'report',
        'COMMIT',
        'end',
      ]
    );
  }
});

test('coverage is explicit and mature only after the 30-day boundary', async () => {
  const db = fixture();
  const result = await readConfiguredPlayerActivity({
    environment: {
      ...environment,
      FIRST_PARTY_ANALYTICS_SPADES_COVERAGE_START_AT: '2026-11-01T00:00:00Z',
      FIRST_PARTY_ANALYTICS_EUCHRE_COVERAGE_START_AT: '2026-11-01T00:00:00Z',
      FIRST_PARTY_ANALYTICS_COVERAGE_HEALTH_CONFIRMED: '1',
    },
    now,
    createClient: db.createClient,
  });

  assert.equal(result.coverage.status, 'recorded_activity_mature');
  assert.deepEqual(result.coverage.matureWindows, ['d1', 'd7', 'd30']);
});

test('an old activation timestamp alone never produces mature coverage', async () => {
  const db = fixture();
  const result = await readConfiguredPlayerActivity({
    environment: {
      ...environment,
      FIRST_PARTY_ANALYTICS_SPADES_COVERAGE_START_AT: '2026-11-01T00:00:00Z',
      FIRST_PARTY_ANALYTICS_EUCHRE_COVERAGE_START_AT: '2026-11-01T00:00:00Z',
    },
    now,
    createClient: db.createClient,
  });

  assert.equal(result.coverage.status, 'partial_coverage');
  assert.equal(result.coverage.collectionHealth, 'unconfirmed');
  assert.equal(result.coverage.maturityReason, 'collection_health_confirmation_required');
  assert.deepEqual(result.coverage.matureWindows, []);
});

test('one failed connection never produces partial totals', async () => {
  const db = fixture('euchre');

  const result = await readConfiguredPlayerActivity({
    environment,
    now,
    createClient: db.createClient,
  });

  assert.equal(result.status, 'unavailable');
  assert.equal(result.combined, null);
  assert.equal(result.spades, null);
  assert.equal(result.euchre, null);

  assert.equal(
    db.calls.filter(([, action]) => action === 'end').length,
    2
  );

  assert.doesNotMatch(
    JSON.stringify(result),
    /private connection error|fixture|reader/
  );
});

test('reporting results do not expose account IDs', async () => {
  const db = fixture();

  const result = await readConfiguredPlayerActivity({
    environment,
    now,
    createClient: db.createClient,
  });

  assert.doesNotMatch(
    JSON.stringify(result),
    /shared-player|spades-player|euchre-player/
  );
});
