import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { getDatabase } from '@netlify/database';
import { accountCanonicalId, accountKey, getStoreWithFallback, getAccountFromEvent, hasClaimedPlayerUsername, listAccountsByCanonicalIds, playerUsernameForAccount } from './_account-utils.mjs';
import { isHostAccount, requireTournamentAdmin } from './_host-auth.mjs';
import { emailVerificationForAccount } from './_email-verification.mjs';
import { currentEvent, mayViewEvent, hiddenTournament } from './_tournament-access.mjs';

let runtimePool;
export function venuePool() {
  runtimePool ||= getDatabase().pool;
  return runtimePool;
}

function eligible(account) {
  return Boolean(accountCanonicalId(account)) && !account.deletedAt && account.status !== 'deleted' && !isHostAccount(account) && !account.hostApproved
    && hasClaimedPlayerUsername(account) && emailVerificationForAccount(account).status === 'verified';
}

export async function redactVenueAccount(principal, pool = venuePool()) {
  const result = await pool.query('SELECT public.redact_venue_account($1) AS affected', [principal]);
  return result.rows[0].affected;
}

async function resolveVenueAccounts(ids, players) {
  const store = getStoreWithFallback('player-accounts');
  const accounts = [];
  for (let index = 0; index < players.length; index += 8) {
    const batch = players.slice(index, index + 8).filter(row => row.account_key);
    const current = await Promise.all(batch.map(row =>
      store.get(row.account_key, { type: 'json', consistency: 'strong' })));
    current.forEach((account, i) => {
      if (accountCanonicalId(account) === batch[i].account_id) accounts.push(account);
    });
  }
  const legacy = ids.filter((_, index) => !players[index].account_key);
  if (legacy.length) accounts.push(...await listAccountsByCanonicalIds(legacy));
  return accounts;
}

const playerActions = ['register', 'switch', 'withdraw'];
const hostActions = ['set-lock', 'configure', 'open-check-in', 'remove-registration', 'check-in',
  'mark-absent', 'promote-backup', 'demote-participant', 'replace', 'finalize-roster', 'start', 'complete'];
const frozen = (phase) => ['finalized', 'live', 'complete'].includes(phase);
const participant = (row) => row.category === 'participant';
const present = (row) => row.attendance === 'checked-in';
const counts = (rows) => {
  const participants = rows.filter(participant).length;
  return { participant: participants, backup: rows.length - participants };
};

class RosterError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireState(condition, message, status = 409) {
  if (!condition) throw new RosterError(status, message);
}

function initialState(event) {
  return { slug: event.slug, phase: 'registration', locked: false, revision: 0,
    participant_capacity: event.rosterCap, backup_capacity: event.backupCapacity };
}

function registrationOpen(event, state) {
  return !state.locked && !frozen(state.phase) && event.registrationStatus === 'open'
    && Date.parse(event.date) > Date.now();
}

// These are self-reported handles. Ignore unspecified names and reserves until promoted.
function repeatedHandles(rows) {
  const seen = new Set();
  const repeated = new Set();
  for (const row of rows.filter(participant)) {
    const handle = row.game_username?.trim().toLowerCase();
    if (!handle) continue;
    if (seen.has(handle)) repeated.add(handle);
    seen.add(handle);
  }
  return repeated;
}

function view(event, state, rows, owner, admin) {
  const repeated = admin && repeatedHandles(rows);
  const signups = rows.map(row => ({
    id: row.id, playerName: row.player_name, category: row.category,
    currentPlayer: row.account_id === owner,
    ...(admin ? {
      gameUsername: row.game_username,
      duplicateHandle: participant(row) && repeated.has(row.game_username?.trim().toLowerCase()),
    } : {}),
    ...(admin || row.account_id === owner ? { attendance: row.attendance } : {}),
  }));
  return {
    tournamentSlug: event.slug, signups, signupCount: rows.filter(participant).length,
    ...counts(rows), participantCapacity: state.participant_capacity, backupCapacity: state.backup_capacity,
    phase: state.phase, locked: state.locked, revision: state.revision,
    open: registrationOpen(event, state), finalized: frozen(state.phase),
  };
}

function exportRoster(rows) {
  const quote = value => {
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [['player_name', 'game_username'], ...rows.filter(row => participant(row) && present(row))
    .map(row => [row.player_name, row.game_username])].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

async function transition(client, event, state, rows, account, admin, payload) {
  const { action, category, signupId, backupId, locked, participantCapacity, backupCapacity } = payload;
  const owner = accountCanonicalId(account);
  const own = rows.find(r => r.account_id === owner);
  const target = rows.find(r => r.id === signupId);
  const checkIn = state.phase === 'check-in';
  const slug = event.slug;
  const change = (row, column, value) => client.query(
    'UPDATE venue_entries SET ' + column + '=$1 WHERE slug=$2 AND id=$3 AND departure IS NULL',
    [value, slug, row.id]);
  if (frozen(state.phase)) {
    if (admin && action === 'start' && state.phase === 'finalized') state.phase = 'live';
    else if (admin && action === 'complete' && state.phase === 'live') state.phase = 'complete';
    else throw new RosterError(409, 'The final roster is frozen.');
    return;
  }
  if (!admin) {
    requireState(registrationOpen(event, state), 'Registration is closed or locked.', 403);
    requireState(!signupId || own?.id === signupId, 'Only your own registration can be changed.', 403);
    if (action === 'register') {
      requireState(!own, 'You already have a registration.');
      requireState(['participant','backup'].includes(category), 'Choose participant or backup.', 400);
      const gameName = String(payload.gameUsername || '').trim();
      requireState(!gameName || /^[a-zA-Z0-9_]{1,32}$/.test(gameName), 'Check the game username.', 400);
      await client.query(
        'INSERT INTO venue_entries(slug,account_id,player_name,game_username,category,account_key) VALUES($1,$2,$3,$4,$5,$6)',
        [slug, owner, playerUsernameForAccount(account), gameName, category, account.email ? accountKey(account.email) : null]);
      return;
    }
    requireState(own && target === own, 'Registration changed. Refresh your roster.');
    if (action === 'withdraw') return change(own, 'departure', 'withdrawn');
    requireState(category === (participant(own) ? 'backup' : 'participant'), 'Choose the other roster.');
    requireState(own.attendance === 'pending', 'Ask the organizer to move you after attendance is recorded.');
    return change(own, 'category', category);
  }
  switch (action) {
    case 'configure':
      requireState(Number.isInteger(participantCapacity) && participantCapacity >= event.minimumPlayers
        && participantCapacity <= 128 && Number.isInteger(backupCapacity) && backupCapacity >= 0
        && backupCapacity <= 128, 'Check the roster capacities.', 400);
      state.participant_capacity = participantCapacity;
      state.backup_capacity = backupCapacity;
      return;
    case 'set-lock':
      requireState(typeof locked === 'boolean', 'Choose a lock state.', 400);
      state.locked = locked;
      return;
    case 'open-check-in':
      requireState(!checkIn, 'Check-in already open.');
      state.phase = 'check-in';
      return;
    case 'finalize-roster': {
      const players = rows.filter(participant);
      requireState(checkIn && players.length >= event.minimumPlayers && players.every(present),
        'Check in all participants and resolve no-shows before finalizing.');
      requireState(!repeatedHandles(players).size, 'Resolve duplicate participant game usernames before finalizing.');
      state.phase = 'finalized';
      state.locked = true;
      return;
    }
    default:
      requireState(target, 'Refresh the roster to select an active registration.');
  }
  switch (action) {
    case 'remove-registration':
      return change(target, 'departure', 'removed');
    case 'mark-absent':
    case 'check-in':
      requireState(checkIn, 'Open check-in first.');
      return change(target, 'attendance', action === 'check-in' ? 'checked-in' : 'absent');
    case 'replace': {
      const reserve = rows.find(r => r.id === backupId);
      requireState(checkIn && participant(target) && target.attendance === 'absent'
        && reserve && !participant(reserve) && present(reserve), 'Select an absent participant and a checked-in backup.');
      await change(target, 'departure', 'replaced');
      await change(reserve, 'category', 'participant');
      return;
    }
    case 'promote-backup':
      requireState(!participant(target) && (!checkIn || present(target)), 'Select an available backup.');
      return change(target, 'category', 'participant');
    case 'demote-participant':
      requireState(participant(target), 'Select a participant.');
      return change(target, 'category', 'backup');
    default:
      throw new RosterError(409, 'Finish the previous event stage first.');
  }
}

async function transact(pool, event, account, admin, payload, resolveAccounts) {
  const client = await pool.connect();
  const { slug } = event;
  const owner = accountCanonicalId(account);
  const actor = admin ? 'host:' + (owner || 'operator-token') : 'player:' + owner;
  const action = payload?.action;
  const write = payload && action !== 'export-csv';
  const active = async () => (await client.query(
    'SELECT * FROM venue_entries WHERE slug=$1 AND departure IS NULL ORDER BY created_at,id', [slug])).rows;
  try {
    await client.query(write ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (owner && write) {
      // Same lock order as the deletion function. A stale session cannot recreate an erased seat.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,417))', [owner]);
      const marker = await client.query("SELECT 1 FROM venue_deleted_accounts WHERE fingerprint=sha256(convert_to($1,'UTF8'))", [owner]);
      requireState(!marker.rowCount, 'This account was deleted.', 403);
    }
    if (write) {
      await client.query('INSERT INTO venue_rosters(slug,participant_capacity,backup_capacity) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [slug, event.rosterCap, event.backupCapacity]);
    }
    // The lock is acquired before reading seats. Every writer uses this same event row.
    const state = (await client.query('SELECT * FROM venue_rosters WHERE slug=$1' + (write ? ' FOR UPDATE' : ''), [slug])).rows[0]
      || initialState(event);
    let rows = await active();
    if (action === 'export-csv') requireState(admin && frozen(state.phase), 'Finalize the roster before export.');
    if (write) {
      const { requestId, ...command } = payload;
      // Retain the operation and a stable replay check without copying game handles into the ledger.
      const digest = createHash('sha256').update(JSON.stringify(command, Object.keys(command).sort())).digest('hex');
      const details = { digest, signupId: command.signupId, backupId: command.backupId };
      if (action === 'set-lock') details.locked = command.locked;
      if (action === 'configure') {
        details.participantCapacity = command.participantCapacity;
        details.backupCapacity = command.backupCapacity;
      }
      if (action === 'register' || action === 'switch') details.category = command.category;
      const prior = (await client.query(
        'SELECT details FROM venue_actions WHERE slug=$1 AND actor=$2 AND request_id=$3',
        [slug, actor, requestId])).rows[0];
      if (prior) {
        // Pre-migration requests stored the original flat command.
        requireState(prior.details.digest === digest || isDeepStrictEqual(prior.details, command), 'Request ID already used for another change.');
      } else {
        if (admin && payload.revision !== undefined) {
          requireState(payload.revision === state.revision, 'Roster changed. Refresh before continuing.');
        }
        await transition(client, event, state, rows, account, admin, payload);
        if (action === 'finalize-roster') {
          const players = rows.filter(participant);
          const ids = players.map(row => row.account_id);
          const accounts = await resolveAccounts(ids, players);
          const names = new Map(accounts.filter(eligible).map(a => [accountCanonicalId(a), playerUsernameForAccount(a)]));
          requireState(ids.every(id => names.has(id)), 'Resolve ineligible player accounts before finalizing.');
          for (const row of players) {
            const name = names.get(row.account_id);
            if (name !== row.player_name) {
              await client.query('UPDATE venue_entries SET player_name=$1 WHERE slug=$2 AND id=$3', [name, slug, row.id]);
            }
          }
        }
        rows = await active();
        const count = counts(rows);
        requireState(count.participant <= state.participant_capacity, 'Participant roster is full.');
        requireState(count.backup <= state.backup_capacity, 'Backup roster is full.');
        state.revision++;
        await client.query(`UPDATE venue_rosters SET phase=$2,locked=$3,participant_capacity=$4,
          backup_capacity=$5,revision=$6 WHERE slug=$1`,
        [slug, state.phase, state.locked, state.participant_capacity, state.backup_capacity, state.revision]);
        await client.query('INSERT INTO venue_actions(slug,revision,actor,request_id,action,details) VALUES($1,$2,$3,$4,$5,$6)',
          [slug, state.revision, actor, requestId, action, details]);
      }
    }
    const result = action === 'export-csv' ? exportRoster(rows) : view(event, state, rows, owner, admin);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function venueRequest(request, slug, payload, admin, dependencies = {}) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
  const json = (statusCode, data) => ({ statusCode, headers, body: JSON.stringify(data) });
  try {
    let account;
    if (admin) {
      const auth = await (dependencies.authorize || requireTournamentAdmin)(request);
      if (auth.error) return json(auth.error.statusCode, { error: auth.error.message });
      requireState(auth.ok && (auth.account || auth.method === 'token'), 'Host access required.', 403);
      account = auth.account;
    } else {
      account = await (dependencies.account || getAccountFromEvent)(request);
      // Cookies are shared across tabs. A stale page must not register the next signed-in player.
      const expected = request.headers?.['x-venue-account'] || request.headers?.['X-Venue-Account'];
      if (expected) requireState(expected === account?.id, 'Account changed. Reload this page before continuing.');
      if (payload) {
        requireState(accountCanonicalId(account), 'Sign in before joining.', 401);
        requireState(eligible(account), 'Use a verified player account with a claimed username.', 403);
      }
    }
    const event = await (dependencies.event || currentEvent)(slug);
    if (!admin && !await mayViewEvent(request, event, account)) return hiddenTournament();
    if (payload) {
      requireState((admin ? [...hostActions, 'export-csv'] : playerActions).includes(payload.action),
        'Action unavailable for this role.', 403);
      requireState(Object.keys(payload).every(key => ['tournamentSlug','action','requestId','signupId','backupId',
        'revision','category','gameUsername','participantCapacity','backupCapacity','locked'].includes(key))
        && (!payload.tournamentSlug || payload.tournamentSlug === slug), 'Invalid roster fields.', 400);
      requireState(Object.values(payload).every(value => ['string','boolean','number'].includes(typeof value)),
        'Use scalar roster fields.', 400);
      for (const field of ['signupId', 'backupId']) {
        if (payload[field] !== undefined) requireState(typeof payload[field] === 'string'
          && /^[0-9a-f-]{36}$/.test(payload[field]), 'Invalid registration ID.', 400);
      }
      requireState(typeof payload.requestId === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(payload.requestId),
        'A request ID is required.', 400);
    }
    requireState(event?.venueRoster && event.slug === slug && event.gameSlug === 'spades'
      && !event.deleted && !event.cancelledAt && !event.seriesId && event.status === 'upcoming',
    'Venue event unavailable.', 404);
    const result = await transact(dependencies.pool || venuePool(), event, account, admin, payload,
      dependencies.resolveAccounts || resolveVenueAccounts);
    if (typeof result === 'string') {
      return { statusCode: 200, headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="participants.csv"' }, body: result };
    }
    return json(200, admin ? { ok: true, rosters: [result] } : { ok: true, ...result });
  } catch (error) {
    if (error instanceof RosterError) return json(error.status, { error: error.message });
    return json(503, { error: 'Roster storage unavailable. Refresh before retrying.' });
  }
}

// Project SQL state into the existing event directory without copying membership to Blobs.
export async function venueDirectory(events, pool) {
  const slugs = events.filter(event => event.venueRoster).map(event => event.slug);
  if (!slugs.length) return events;
  let states;
  try {
    const { rows } = await (pool || venuePool()).query('SELECT * FROM venue_rosters WHERE slug=ANY($1::text[])', [slugs]);
    states = new Map(rows.map(row => [row.slug, row]));
  } catch {
    return events.map(event => event.venueRoster ? { ...event, registrationStatus: 'closed' } : event);
  }
  return events.map(event => {
    const state = states.get(event.slug);
    if (!state || !event.venueRoster || event.deleted) return event;
    return { ...event, rosterCap: state.participant_capacity, backupCapacity: state.backup_capacity,
      venuePhase: state.phase, registrationStatus: state.locked ? 'closed' : event.registrationStatus,
      status: ['live','complete'].includes(state.phase) ? state.phase : event.status };
  });
}
