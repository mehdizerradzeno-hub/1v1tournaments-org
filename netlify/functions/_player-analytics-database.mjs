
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
  coverageStartAt,
  createClient,
}) {
  const client = createClient(config);

  try {
    await client.connect();

    await client.query('BEGIN READ ONLY');

    const rows = await readGameActivitySubjects(
      client, game, now, coverageStartAt
    );

    await client.query('COMMIT');

    return rows;

  } finally {
    await client.end();
  }
}

function coverageBoundary(environment, game) {
  const raw = String(environment[`FIRST_PARTY_ANALYTICS_${game.toUpperCase()}_COVERAGE_START_AT`] || '').trim();
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function reportingEndpointConfig(environment, game) {
  const raw = String(environment[`${game.toUpperCase()}_ANALYTICS_REPORTING_ENDPOINT`] || '').trim();
  const token = String(environment.FIRST_PARTY_ANALYTICS_REPORTING_TOKEN || '').trim();
  if (!raw || !token) throw new Error('Reporting endpoint is not configured');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid reporting endpoint');
  }
  return { url: url.toString(), token };
}

async function readReportingEndpoint({ environment, game, signal }) {
  const { url, token } = reportingEndpointConfig(environment, game);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ windowDays: 30 }),
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw new Error(`Reporting endpoint unavailable: ${response.status}`);
  const payload = await response.json();
  if (!payload || payload.ok !== true || payload.game !== game || !Array.isArray(payload.subjects)) {
    throw new Error('Invalid reporting endpoint response');
  }
  if (payload.subjects.length > 50000) throw new Error('Activity report limit exceeded');
  return payload.subjects.map(subject => ({
    subject_key: subject?.pseudonym,
    last_activity_date: subject?.lastActivityDate,
  }));
}

function coverageFor(environment, now, status, gameStarts = []) {
  const healthConfirmed = String(
    environment.FIRST_PARTY_ANALYTICS_COVERAGE_HEALTH_CONFIRMED || ''
  ).trim() === '1';

  if (status === 'not_connected') {
    return {
      status: 'not_collected',
      label: 'Not collected',
      historicalCoverageVerified: false,
      collectionHealth: 'not_connected',
      matureWindows: [],
    };
  }
  if (status === 'unavailable') {
    return {
      status: 'unavailable',
      label: 'Unavailable',
      historicalCoverageVerified: false,
      collectionHealth: 'unavailable',
      matureWindows: [],
    };
  }
  const starts = gameStarts.filter(Boolean);
  const earliest = starts.length ? new Date(Math.min(...starts.map((value) => value.getTime()))) : null;
  const ageDays = earliest ? Math.max(0, (now.getTime() - earliest.getTime()) / 86400000) : 0;
  const matureWindows = ['d1', 'd7', 'd30'].filter((window) => {
    const required = window === 'd1' ? 1 : window === 'd7' ? 7 : 30;
    return Boolean(earliest && healthConfirmed && ageDays >= required);
  });
  const mature = Boolean(earliest && healthConfirmed && ageDays >= 30);
  return {
    status: mature ? 'recorded_activity_mature' : 'partial_coverage',
    label: mature ? 'Recorded activity with mature coverage' : 'Partial coverage',
    historicalCoverageVerified: false,
    collectionHealth: healthConfirmed ? 'operator_confirmed' : 'unconfirmed',
    maturityReason: mature
      ? 'coverage_age_and_health_confirmed'
      : healthConfirmed
        ? 'coverage_window_not_mature'
        : 'collection_health_confirmation_required',
    coverageStartAt: earliest?.toISOString() || null,
    matureWindows,
  };
}

function unavailable(status, coverage = coverageFor(process.env, new Date(), status)) {
  return {
    status,
    spades: null,
    euchre: null,
    combined: null,
    coverage,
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
    return unavailable('not_connected', coverageFor(environment, now, 'not_connected'));
  }

  try {
    const endpointMode = Boolean(
      environment.SPADES_ANALYTICS_REPORTING_ENDPOINT &&
      environment.EUCHRE_ANALYTICS_REPORTING_ENDPOINT
    );
    if (endpointMode) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6500);
      try {
        const results = await Promise.all([
          readReportingEndpoint({ environment, game: 'spades', signal: controller.signal }),
          readReportingEndpoint({ environment, game: 'euchre', signal: controller.signal }),
        ]);
        const report = summarizePlayerActivity({
          spades: results[0],
          euchre: results[1],
          now,
        });
        return {
          status: 'recorded_activity',
          ...report,
          coverage: coverageFor(environment, now, 'recorded_activity', [
            coverageBoundary(environment, 'spades'),
            coverageBoundary(environment, 'euchre'),
          ]),
        };
      } finally {
        clearTimeout(timeout);
      }
    }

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
        coverageStartAt: coverageBoundary(environment, 'spades'),
        createClient,
      }),

      readSource({
        config: euchreConfig,
        game: 'euchre',
        now,
        coverageStartAt: coverageBoundary(environment, 'euchre'),
        createClient,
      }),
    ]);

    if (results.some(result => result.status !== 'fulfilled')) {
      return unavailable('unavailable', coverageFor(environment, now, 'unavailable'));
    }

    const report = summarizePlayerActivity({
      spades: results[0].value,
      euchre: results[1].value,
      now,
    });

    return {
      status: 'recorded_activity',
      ...report,
      coverage: coverageFor(environment, now, 'recorded_activity', [
        coverageBoundary(environment, 'spades'),
        coverageBoundary(environment, 'euchre'),
      ]),
    };

  } catch {
    return unavailable('unavailable', coverageFor(environment, now, 'unavailable'));
  }
}
