
import pg from 'pg';

import {
  readGameActivitySubjects,
  summarizePlayerActivity,
} from './_player-activity-analytics.mjs';

export function reportingDatabaseConfig(value) {
  const url = new URL(value);

  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !url.password ||
    !url.pathname.slice(1) ||
    url.hash
  ) {
    throw new Error('Invalid reporting database configuration');
  }

  for (const [key, value] of url.searchParams) {
    if (
      key !== 'sslmode' ||
      !['require', 'verify-full'].includes(value)
    ) {
      throw new Error('Unsupported reporting connection option');
    }
  }

  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),

    ssl: {
      rejectUnauthorized: true,
    },

    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    query_timeout: 6500,
    application_name: 'hub-founder-analytics',
  };
}

async function readSource({
  config,
  game,
  now,
  createClient,
}) {
  const client = createClient(config);

  try {
    await client.connect();

    await client.query('BEGIN READ ONLY');

    const rows = await readGameActivitySubjects(
      client, game, now
    );

    await client.query('COMMIT');

    return rows;

  } finally {
    await client.end();
  }
}

function unavailable(status) {
  return {
    status,
    spades: null,
    euchre: null,
    combined: null,
  };
}

export async function readConfiguredPlayerActivity({
  environment = process.env,
  now = new Date(),
  createClient = config => new pg.Client(config),
} = {}) {
  if (
    environment.FIRST_PARTY_ANALYTICS_GAME_REPORTING_ENABLED
      !== '1'
  ) {
    return unavailable('not_connected');
  }

  try {
    const spadesConfig = reportingDatabaseConfig(
      environment.SPADES_ANALYTICS_REPORTING_DATABASE_URL
    );

    const euchreConfig = reportingDatabaseConfig(
      environment.EUCHRE_ANALYTICS_REPORTING_DATABASE_URL
    );

    const results = await Promise.allSettled([
      readSource({
        config: spadesConfig,
        game: 'spades',
        now,
        createClient,
      }),

      readSource({
        config: euchreConfig,
        game: 'euchre',
        now,
        createClient,
      }),
    ]);

    if (results.some(result => result.status !== 'fulfilled')) {
      return unavailable('unavailable');
    }

    const report = summarizePlayerActivity({
      spades: results[0].value,
      euchre: results[1].value,
      now,
    });

    return {
      status: 'recorded_activity',
      ...report,
    };

  } catch {
    return unavailable('unavailable');
  }
}
