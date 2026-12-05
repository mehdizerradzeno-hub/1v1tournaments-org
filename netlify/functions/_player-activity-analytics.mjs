
const MAX_SUBJECTS = 50_000;

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const GAME_VIEWS = Object.freeze({
  spades: 'public.player_analytics_reportable_events',
  euchre: 'public.euchre_player_analytics_reportable_events',
});

function easternDate(value) {
  const parts = Object.fromEntries(
    formatter.formatToParts(value)
      .map(part => [part.type, part.value])
  );

  return `${parts.year}-${parts.month}-${parts.day}`;
}

function previousDate(today, days) {
  const date = new Date(`${today}T12:00:00Z`);

  date.setUTCDate(date.getUTCDate() - days);

  return date.toISOString().slice(0, 10);
}

function validDate(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(`${value}T12:00:00Z`);

  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

// Only the two fixed, deletion-filtered views are eligible.
// Subject identifiers remain inside server-side reporting.
export async function readGameActivitySubjects(
  database,
  game,
  now = new Date(),
  coverageStartAt = null,
) {
  if (!Object.hasOwn(GAME_VIEWS, game)) {
    throw new Error('Unsupported analytics game');
  }

  if (!Number.isFinite(now.getTime())) {
    throw new Error('Invalid reporting date');
  }

  const view = GAME_VIEWS[game];
  const today = easternDate(now);
  const earliest = previousDate(today, 29);

  const result = await database.query(`
    SELECT
      subject_key,
      MAX(
        (occurred_at AT TIME ZONE 'America/New_York')::date
      )::text AS last_activity_date
    FROM ${view}
    WHERE game = $1
      AND identity_class = 'authenticated_human'
      AND canonical_account_id = subject_key
      AND occurred_at >= GREATEST(
        ($2::date::timestamp AT TIME ZONE 'America/New_York'),
        COALESCE($4::timestamptz, '-infinity'::timestamptz)
      )
      AND occurred_at <= $3::timestamptz
      AND event_type IN (
        'activity',
        'match_started',
        'match_completed',
        'match_abandoned',
        'match_forfeited',
        'tournament_registered',
        'tournament_participated',
        'league_joined',
        'league_participated'
      )
    GROUP BY subject_key
    ORDER BY subject_key
    LIMIT $5
  `, [
    game,
    earliest,
    now.toISOString(),
    coverageStartAt && Number.isFinite(coverageStartAt.getTime())
      ? coverageStartAt.toISOString()
      : null,
    MAX_SUBJECTS + 1,
  ]);

  if (
    !Array.isArray(result.rows) ||
    result.rows.length > MAX_SUBJECTS
  ) {
    throw new Error('Activity report limit exceeded');
  }

  return result.rows;
}

function normalizeSubjects(rows, earliest, today) {
  if (
    !Array.isArray(rows) ||
    rows.length > MAX_SUBJECTS
  ) {
    throw new Error('Invalid activity inventory');
  }

  const subjects = new Map();

  for (const row of rows) {
    const id = row.subject_key;
    const date = row.last_activity_date;

    if (
      typeof id !== 'string' ||
      !id ||
      id !== id.trim() ||
      id.length > 256 ||
      !validDate(date) ||
      date < earliest ||
      date > today
    ) {
      throw new Error('Invalid activity subject');
    }

    const previous = subjects.get(id);

    if (!previous || date > previous) {
      subjects.set(id, date);
    }
  }

  return subjects;
}

function countWindows(subjects, today) {
  const week = previousDate(today, 6);
  const month = previousDate(today, 29);

  let dau = 0;
  let wau = 0;
  let mau = 0;

  for (const date of subjects.values()) {
    if (date === today) dau++;
    if (date >= week) wau++;
    if (date >= month) mau++;
  }

  return { dau, wau, mau };
}

export function summarizePlayerActivity({
  spades,
  euchre,
  now = new Date(),
}) {
  if (!Number.isFinite(now.getTime())) {
    throw new Error('Invalid reporting date');
  }

  const today = easternDate(now);
  const earliest = previousDate(today, 29);

  const spadesSubjects = normalizeSubjects(
    spades, earliest, today
  );

  const euchreSubjects = normalizeSubjects(
    euchre, earliest, today
  );

  const combined = new Map(spadesSubjects);

  for (const [id, date] of euchreSubjects) {
    const previous = combined.get(id);

    if (!previous || date > previous) {
      combined.set(id, date);
    }
  }

  const spadesMetrics = countWindows(
    spadesSubjects, today
  );

  const euchreMetrics = countWindows(
    euchreSubjects, today
  );

  const combinedMetrics = countWindows(
    combined, today
  );

  return {
    version: 1,
    timezone: 'America/New_York',
    asOf: now.toISOString(),
    activityDate: today,
    includesPartialCurrentDay: true,
    historicalCoverageVerified: false,
    identityScope: 'authenticated-human-canonical-account',
    spades: spadesMetrics,
    euchre: euchreMetrics,
    combined: combinedMetrics,
    overlap: {
      dau: spadesMetrics.dau +
        euchreMetrics.dau - combinedMetrics.dau,
      wau: spadesMetrics.wau +
        euchreMetrics.wau - combinedMetrics.wau,
      mau: spadesMetrics.mau +
        euchreMetrics.mau - combinedMetrics.mau,
    },
  };
}

// A missing game database must never be reported as zero.
export async function readPlatformPlayerActivity({
  spadesDatabase,
  euchreDatabase,
  now = new Date(),
}) {
  if (!spadesDatabase || !euchreDatabase) {
    throw new Error('Player activity sources unavailable');
  }

  const [spades, euchre] = await Promise.all([
    readGameActivitySubjects(spadesDatabase, 'spades', now),
    readGameActivitySubjects(euchreDatabase, 'euchre', now),
  ]);

  return summarizePlayerActivity({
    spades,
    euchre,
    now,
  });
}
