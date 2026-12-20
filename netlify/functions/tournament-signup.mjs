import { withActiveRegistrationAccount } from './_registration-retirement.mjs';
import { guardResponse } from './_registration-guard.mjs';
import { isLeagueTournament } from '../../src/lib/tournamentLifecycle.js';
import { activeRegistration, ownsSignup, registrationStore } from './_standard-registration.mjs';
import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';
import { venueRequest } from './_tournament-roster.mjs';
import { currentEvent, hiddenTournament, mayViewEvent, mayViewSlug } from './_tournament-access.mjs';
import { createHash, randomUUID } from 'node:crypto';

import { getStore } from '@netlify/blobs';

import {
  accountCanonicalId,
  getAccountFromEvent,
  getStoreWithFallback,
  hasClaimedPlayerUsername,
  playerUsernameForAccount,
} from './_account-utils.mjs';
import {
  HOST_ACCOUNT_PLAYER_BLOCK_CODE,
  HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
  isHostAccount,
  isHostSignup,
} from './_host-auth.mjs';
import { loadEuchrePilotPolicy } from './_euchre-pilot-utils.mjs';
import { loadTournamentSettings, normalizeRegistrationStatus } from './_tournament-settings-utils.mjs';
import { evaluateEuchrePilotSignupAccess } from '../../src/lib/euchrePilot.js';
import { isCancelledTournamentSlug } from '../../src/lib/tournamentCancellation.js';
import { siteData } from '../../src/lib/siteData.js';

const MAX_FIELD_LENGTH = 500;

const headers = {
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'private, no-store',
  'Content-Type': 'application/json',
};

function json(statusCode, body) {
  return {
    statusCode,
    headers,
    body: JSON.stringify(body),
  };
}

function cleanText(value) {
  return String(value || '').trim().slice(0, MAX_FIELD_LENGTH);
}

function cleanEmail(value) {
  return cleanText(value).toLowerCase();
}

function publicTournamentDate(tournamentSlug) {
  return siteData.tournaments.find((tournament) => tournament.slug === tournamentSlug)?.date || '';
}

async function registrationWindow(tournamentSlug) {
  const [settings, stored, bracket] = await Promise.all([
    loadTournamentSettings(tournamentSlug),
    currentEvent(tournamentSlug),
    loadTournamentBracket(tournamentSlug),
  ]);
  const tournament = stored || siteData.tournaments.find(row => row.slug === tournamentSlug);
  const date = settings?.date || stored?.date || publicTournamentDate(tournamentSlug);
  const registrationStatus = normalizeRegistrationStatus(settings?.registrationStatus || tournament?.registrationStatus);
  const message = bracket ? 'The bracket is already committed. Contact the host.'
    : !tournament || tournament.deleted || tournament.cancelledAt || tournament.venueRoster
      || !['upcoming', 'scheduled', 'registration open'].includes(cleanText(tournament.status || 'upcoming').toLowerCase())
      || !Number.isFinite(Date.parse(date)) ? 'Registration is unavailable for this event.'
    : registrationClosedMessage(registrationStatus) || tournamentStartedMessage(date);
  const standard = ['spades', 'euchre'].includes(tournament?.gameSlug || 'spades')
    && !isLeagueTournament(tournament) && !isLeagueTournament(settings)
    && tournament?.competitionMode !== 'league' && !tournament?.competitionMeta?.matchAssignmentId;
  return { settings, tournament, date, standard, message };
}

function isEmailLike(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function getBracketStore() {
  return getStoreWithFallback('tournament-brackets', { consistency: 'strong', getStore });
}

function emailKey(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function signupKey(tournamentSlug, contactEmail) {
  return `${tournamentSlug}/${emailKey(contactEmail)}.json`;
}

export function publicSignup(signup, currentAccount = null) {
  return {
    id: signup.id,
    accountId: signup.accountId || '',
    canonicalAccountId: signup.canonicalAccountId || signup.accountCanonicalId || signup.accountId || '',
    tournamentSlug: signup.tournamentSlug,
    playerName: signup.playerName,
    playerHandle: signup.playerHandle,
    status: signup.status,
    createdAt: signup.createdAt,
    currentPlayer: ownsSignup(signup, currentAccount),
  };
}

const withdrawalsPaused = true;

function withdrawable(row) {
  if (withdrawalsPaused) return false;
  return row?.id && !isHostSignup(row) && !row.category
    && ['registered', 'checked-in', 'checked_in', 'checkedin'].includes(cleanText(row.status || 'registered').toLowerCase());
}

/**
 * Reattach a pre-username signup to its canonical account. The supplied
 * `playerHandle` is derived from the authenticated account immediately before
 * this call, never from a browser request. Refresh both visible identity
 * fields so a legacy temporary name cannot stay on an active roster.
 */
export function relinkSignupIdentity(existing, {
  account,
  contactEmail,
  now,
  playerHandle,
  tournamentSlug,
}) {
  return {
    ...existing,
    tournamentSlug,
    accountId: account.id,
    accountCanonicalId: accountCanonicalId(account),
    canonicalAccountId: accountCanonicalId(account),
    accountEmail: account.email,
    playerName: playerHandle,
    contactEmail,
    playerHandle,
    status: existing.status || 'registered',
    createdAt: existing.createdAt || now,
    updatedAt: now,
  };
}

async function signupRows(store, tournamentSlug) {
  const { blobs } = await store.list({ prefix: tournamentSlug + '/' });
  const rows = [];
  for (let i = 0; i < blobs.length; i += 16) {
    const batch = await Promise.all(blobs.slice(i, i + 16).map(async ({ key }) => ({
      key, row: await store.get(key, { type: 'json' }),
    })));
    rows.push(...batch.filter(item => item.row));
  }
  return rows;
}

function activePlayers(rows) {
  return rows.map(item => item.row).filter(row => activeRegistration(row) && !isHostSignup(row))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

async function publicSignupSummary(store, tournamentSlug, currentAccount = null) {
  const [rows, window] = await Promise.all([signupRows(store, tournamentSlug), registrationWindow(tournamentSlug)]);
  return summarize(rows, window, tournamentSlug, currentAccount);
}

function summarize(rows, window, tournamentSlug, currentAccount) {
  const signups = activePlayers(rows);
  const mine = rows.filter(({ row }) => ownsSignup(row, currentAccount));
  const own = mine.length === 1 ? mine[0].row : null;
  return {
    tournamentSlug,
    signupCount: signups.length,
    signups: signups.map(signup => publicSignup(signup, currentAccount)),
    settings: window.settings,
    canWithdraw: Boolean(window.standard && !window.message && withdrawable(own)),
    previousSignupId: own?.status === 'withdrawn' ? own.id : null,
    full: Boolean(window.standard && Number(window.tournament?.rosterCap) > 0
      && signups.length >= Number(window.tournament.rosterCap)),
  };
}

async function loadTournamentBracket(tournamentSlug) {
  const store = getBracketStore();
  return store.get(`${tournamentSlug}.json`, { type: 'json' });
}

function registrationClosedMessage(status) {
  if (status === 'closed') {
    return 'Registration is closed for this tournament.';
  }

  if (status === 'coming-soon') {
    return 'Registration is not open for this tournament yet.';
  }

  return '';
}

function tournamentStartedMessage(dateValue) {
  const startDate = new Date(cleanText(dateValue));

  if (Number.isNaN(startDate.getTime())) {
    return '';
  }

  return startDate.getTime() <= Date.now()
    ? 'This event has already started. Registration is closed.'
    : '';
}

export async function handleTournamentSignupEvent(event, dependencies = {}) {
  const resolveAccount = dependencies.getAccountFromEvent || getAccountFromEvent;
  if (event.httpMethod === 'OPTIONS') {
    return json(204, {});
  }

  if (event.httpMethod === 'GET') {
    const tournamentSlug = cleanText(event.queryStringParameters?.slug);

    if (!tournamentSlug) {
      return json(400, { error: 'Choose a tournament before loading signups.' });
    }

    if (tournamentSlug.startsWith('venue-r2-')) return venueRequest(event, tournamentSlug, null, false);
    try {
      if (!await mayViewSlug(event, tournamentSlug)) return hiddenTournament();
      const store = registrationStore();
      let account = null;

      try {
        account = await resolveAccount(event);
      } catch (accountError) {
        console.error('Account lookup failed during signup summary', accountError);
      }

      if (event.queryStringParameters?.view === 'card') {
        const players = activePlayers(await signupRows(store, tournamentSlug));
        return json(200, {
          ok: true, signupCount: players.length, registered: players.some(player => ownsSignup(player, account)),
        });
      }
      const summary = await publicSignupSummary(store, tournamentSlug, account);

      return json(200, {
        ok: true,
        ...summary,
      });
    } catch (error) {
      console.error('Tournament signup summary failed', error);
      return json(500, { error: 'Signup storage is not available yet.' });
    }
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use GET to load signups or POST to submit a tournament signup.' });
  }

  let payload;

  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Signup payload must be valid JSON.' });
  }

  const tournamentSlug = cleanText(payload.tournamentSlug);

  if (isCancelledTournamentSlug(tournamentSlug)) {
    return json(410, {
      error: 'This event was cancelled and does not accept registration or check-in.',
      code: 'tournament_cancelled',
    });
  }

  if (tournamentSlug.startsWith('venue-r2-')) return venueRequest(event, tournamentSlug, payload, false);
  let account;

  try {
    account = await resolveAccount(event);
  } catch (accountError) {
    console.error('Account lookup failed during signup', accountError);
    return json(500, { error: 'Player account lookup is not available yet.' });
  }

  if (!account) {
    return json(401, { error: 'Create or sign in to a player account before signing up.' });
  }

  if (isHostAccount(account)) {
    return json(403, {
      error: HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
      code: HOST_ACCOUNT_PLAYER_BLOCK_CODE,
    });
  }

  // New registrations must prove email possession. Existing true/missing
  // legacy flags preserve their admission semantics without claiming proof.
  if (account.emailVerified === false) {
    return json(403, { error: 'Verify this player account email before joining a tournament.' });
  }

  const contactEmail = cleanEmail(account.email);
  const playerHandle = playerUsernameForAccount(account);
  const playerName = playerHandle;
  const notes = cleanText(payload.notes);

  if (!tournamentSlug) {
    return json(400, { error: 'Choose a tournament before signing up.' });
  }

  if (!account.id || !/^[a-z0-9_-]+$/i.test(tournamentSlug)) return json(400, { error: 'Invalid registration.' });
  const withdrawing = payload.action === 'withdraw';
  if (payload.category || (payload.action && !withdrawing)
    || (withdrawing && (!payload.signupId || Object.keys(payload).some(key => !['action', 'tournamentSlug', 'signupId'].includes(key))))) {
    return json(400, { error: 'Invalid registration request.' });
  }
  if (!withdrawing && (!playerHandle || !hasClaimedPlayerUsername(account))) {
    return json(409, {
      error: 'Choose a unique username in your 1v1 account before joining a tournament.',
      code: 'username_required',
    });
  }
  if (!isEmailLike(contactEmail)) return json(400, { error: 'Enter a valid contact email.' });

  try {
    // Do not allocate a guard for an unknown or inaccessible event.
    const target = await currentEvent(tournamentSlug) || siteData.tournaments.find(row => row.slug === tournamentSlug);
    if (!target || !await mayViewEvent(event, target, account)) return hiddenTournament();
    return await guardResponse(tournamentSlug, json, async commit => {
      const store = registrationStore();
      const window = await registrationWindow(tournamentSlug);
      if (!await mayViewEvent(event, window.tournament, account)) return hiddenTournament();
      if (window.tournament?.deleted || window.tournament?.status === 'deleted') {
        return json(410, { error: 'This tournament has been deleted.', code: 'tournament_deleted' });
      }
      if (!window.tournament) return hiddenTournament();

      const rows = await signupRows(store, tournamentSlug);
      const byAccount = signupKey(tournamentSlug, account.id);
      const existingByLegacyEmail = signupKey(tournamentSlug, contactEmail);
      const matches = rows.filter(({ row, key }) => ownsSignup(row, account)
        || key === byAccount || key === existingByLegacyEmail);
      const stale = () => json(409, { error: 'Registration changed. Refresh to check your spot.', code: 'registration_changed' });
      if (matches.length > 1) return stale();
      const key = matches[0]?.key || byAccount;
      const loaded = await store.getWithMetadata(key, { type: 'json' });
      const existing = loaded?.data;
      if (matches[0]?.row?.id !== existing?.id || matches[0]?.row?.status !== existing?.status) return stale();
      if (existing && (!loaded.etag || !ownsSignup(existing, account) || existing.tournamentSlug !== tournamentSlug)) {
        return stale();
      }
      const current = activeRegistration(existing);
      const response = (status, signup) => json(status, {
        ok: true,
        signup: signup ? publicSignup(signup, account) : null,
        summary: summarize(rows, window, tournamentSlug, account),
      });
      if (withdrawing) {
        if (!window.standard || !existing || payload.signupId !== existing.id) return stale();
        if (!current) return response(200, null);
        if (!withdrawable(existing)) return stale();
      }
      if (window.message) return json(403, { error: window.message, code: 'registration_locked' });

      const now = new Date().toISOString();
      const save = (record, status) => withActiveRegistrationAccount(account,
        () => json(403, { code: 'registration_retired', error: 'This account cannot register.' }),
        async accountCommit => {
          const started = tournamentStartedMessage(window.date);
          if (started) return json(403, { error: started, code: 'registration_locked' });
          const saved = await commit(() => accountCommit(() => store.setJSON(key, record, {
            ...(loaded ? { onlyIfMatch: loaded.etag } : { onlyIfNew: true }),
            metadata: { tournamentSlug, status: record.status, createdAt: record.createdAt },
          })));
          if (saved.modified !== true) return stale();
          if (matches.length) matches[0].row = record;
          else rows.push({ key, row: record });
          return response(status, withdrawing ? null : record);
        });

      if (withdrawing) {
        // One conditional write changes membership and appends the audit event.
        // Do not retain contact details, notes or display names in inactive rows.
        return save({
          id: existing.id, tournamentSlug, accountId: account.id, canonicalAccountId: accountCanonicalId(account),
          status: 'withdrawn', createdAt: existing.createdAt, updatedAt: now,
          withdrawals: [...(existing.withdrawals || []), {
            signupId: existing.id, registeredAt: existing.createdAt, priorStatus: existing.status, withdrawnAt: now,
          }],
        }, 200);
      }
      // Bind a rejoin to the withdrawal the player actually saw. A delayed
      // retry of the original join cannot re-enroll a withdrawn account.
      const prior = existing?.withdrawals?.at(-1)?.signupId;
      if ((payload.previousSignupId || null) !== (prior || null)) return stale();
      const signupCount = activePlayers(rows).length;
      const pilotPolicy = await loadEuchrePilotPolicy(tournamentSlug);
      const pilotAccess = evaluateEuchrePilotSignupAccess(pilotPolicy, accountCanonicalId(account), {
        existing: current, signupCount,
      });
      if (!pilotAccess.allowed) return json(403, { error: pilotAccess.message, code: pilotAccess.code });
      if (current) {
        if (existing.playerHandle === playerHandle && existing.playerName === playerName) return response(200, existing);
        const linkedSignup = relinkSignupIdentity(existing, { account, contactEmail, now, playerHandle, tournamentSlug });
        return save(linkedSignup, 200);
      }
      if (window.standard && Number(window.tournament.rosterCap) > 0 && signupCount >= Number(window.tournament.rosterCap)) {
        return json(409, { error: 'This tournament is full.', code: 'tournament_full' });
      }
      return save({
        id: randomUUID(), tournamentSlug, accountId: account.id,
        accountCanonicalId: accountCanonicalId(account), canonicalAccountId: accountCanonicalId(account),
        accountEmail: account.email, playerName, contactEmail, playerHandle, notes,
        status: 'registered', createdAt: now, updatedAt: now, withdrawals: existing?.withdrawals || [],
      }, 201);
    });
  } catch (error) {
    console.error('Tournament signup failed', error);
    return json(500, { error: 'Signup storage is not available yet.' });
  }
}

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handleTournamentSignupEvent);
}
