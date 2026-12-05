
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  readGameActivitySubjects,
  readPlatformPlayerActivity,
  summarizePlayerActivity,
} from '../netlify/functions/_player-activity-analytics.mjs';

const now = new Date('2026-12-04T20:00:00Z');

function subject(id, date) {
  return {
    subject_key: id,
    last_activity_date: date,
  };
}

test('daily weekly and monthly boundaries are correct', () => {
  const result = summarizePlayerActivity({
    now,
    spades: [
      subject('today', '2026-12-04'),
      subject('weekly', '2026-11-28'),
      subject('monthly', '2026-11-05'),
    ],
    euchre: [],
  });

  assert.deepEqual(result.spades, {
    dau: 1,
    wau: 2,
    mau: 3,
  });
});

test('same canonical account is deduplicated across games', () => {
  const result = summarizePlayerActivity({
    now,
    spades: [
      subject('shared', '2026-12-04'),
      subject('spades-only', '2026-12-04'),
    ],
    euchre: [
      subject('shared', '2026-12-04'),
      subject('euchre-only', '2026-12-04'),
    ],
  });

  assert.equal(result.spades.dau, 2);
  assert.equal(result.euchre.dau, 2);
  assert.equal(result.combined.dau, 3);
  assert.equal(result.overlap.dau, 1);
});

test('latest cross-game activity determines combined windows', () => {
  const result = summarizePlayerActivity({
    now,
    spades: [
      subject('shared', '2026-11-10'),
    ],
    euchre: [
      subject('shared', '2026-12-04'),
    ],
  });

  assert.deepEqual(result.combined, {
    dau: 1,
    wau: 1,
    mau: 1,
  });

  assert.equal(result.overlap.dau, 0);
  assert.equal(result.overlap.mau, 1);
});

test('Eastern midnight defines the daily boundary', () => {
  const result = summarizePlayerActivity({
    now: new Date('2026-12-05T04:59:59Z'),
    spades: [subject('player', '2026-12-04')],
    euchre: [],
  });

  assert.equal(result.activityDate, '2026-12-04');
  assert.equal(result.spades.dau, 1);
});

test('empty healthy sources return real zero counts', () => {
  const result = summarizePlayerActivity({
    now,
    spades: [],
    euchre: [],
  });

  assert.deepEqual(result.combined, {
    dau: 0,
    wau: 0,
    mau: 0,
  });

  assert.equal(
    result.historicalCoverageVerified,
    false
  );
});

test('out-of-window and invalid dates are rejected', () => {
  for (const date of [
    '2026-11-04',
    '2026-12-05',
    '2026-11-31',
    'invalid',
  ]) {
    assert.throws(() => summarizePlayerActivity({
      now,
      spades: [subject('player', date)],
      euchre: [],
    }), /Invalid activity subject/);
  }
});

test('report never exposes canonical account identifiers', () => {
  const result = summarizePlayerActivity({
    now,
    spades: [
      subject('private-canonical-account', '2026-12-04'),
    ],
    euchre: [],
  });

  assert.doesNotMatch(
    JSON.stringify(result),
    /private-canonical-account/
  );
});

test('queries use protected views and organic identity filters', async () => {
  for (const game of ['spades', 'euchre']) {
    const database = {
      async query(sql, params) {
        assert.match(sql, /reportable_events/);
        assert.match(sql, /authenticated_human/);
        assert.match(sql, /canonical_account_id = subject_key/);
        assert.match(sql, /occurred_at <= \$3/);
        assert.match(sql, /GROUP BY subject_key/);

        assert.deepEqual(params, [
          game,
          '2026-11-05',
          now.toISOString(),
          null,
          50001,
        ]);

        return { rows: [] };
      },
    };

    await readGameActivitySubjects(database, game, now);
  }
});

test('unsupported games cannot inject SQL identifiers', async () => {
  await assert.rejects(
    readGameActivitySubjects(
      {},
      'invalid-game',
      now
    ),
    /Unsupported analytics game/
  );
});

test('missing source is unavailable rather than zero', async () => {
  await assert.rejects(
    readPlatformPlayerActivity({
      now,
      spadesDatabase: {},
    }),
    /sources unavailable/
  );
});

test('database failure cannot produce a partial platform total', async () => {
  await assert.rejects(
    readPlatformPlayerActivity({
      now,
      spadesDatabase: {
        query: async () => ({ rows: [] }),
      },
      euchreDatabase: {
        query: async () => {
          throw new Error('Synthetic database failure');
        },
      },
    }),
    /Synthetic database failure/
  );
});

test('oversized source fails without silently truncating', async () => {
  await assert.rejects(
    readGameActivitySubjects({
      query: async () => ({
        rows: Array(50001).fill(
          subject('fixture', '2026-12-04')
        ),
      }),
    }, 'spades', now),
    /report limit exceeded/
  );
});
