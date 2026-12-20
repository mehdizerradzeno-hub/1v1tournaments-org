import { activeRegistration, registrationStore } from './_standard-registration.mjs';
import { assignedPilotSeat, privateAssignmentBracket, currentEvent, isPrivateEvent, privateMember, accountMayView, hiddenTournament } from './_tournament-access.mjs';
import { createHash, randomBytes } from 'node:crypto';

import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';

import {
  cleanEmail,
  cleanText,
  accountCanonicalId,
  getAccountFromEvent,
  getBoundPlayerUsername,
  getJsonWithRetry,
  getStoreWithFallback,
  publicAccount,
} from './_account-utils.mjs';
import {
  HOST_ACCOUNT_PLAYER_BLOCK_CODE,
  HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
  isHostAccount,
  isHostSignup,
} from './_host-auth.mjs';
import { SHARED_IDENTITY_PROTOCOL_VERSION } from './_shared-account-utils.mjs';
import { isHostedTournamentDeleted } from './_tournament-events-utils.mjs';
import {
  assertTournamentMatchNotRevoked,
  loadTournamentMatchRevocation,
} from './_tournament-teardown-utils.mjs';
import {
  TOURNAMENT_MATCH_TICKET_TTL_MS,
  TournamentGameContractError,
  assertTournamentTicketAccess,
  buildTournamentLaunchUrl,
  buildTournamentReturnPath,
  normalizeTournamentGame,
  tournamentSeat,
} from './_tournament-game-contract.mjs';

const SPADES_MATCH_BASE_URL = process.env.SPADES_MATCH_BASE_URL || 'https://1v1spades.com/match';
const SPADES_USERNAME_CONTRACT_VERSION = '2026-10-13-username-1';
const EUCHRE_MATCH_BASE_URL = process.env.EUCHRE_MATCH_BASE_URL || '';
const GIN_MATCH_BASE_URL = process.env.GIN_MATCH_BASE_URL || 'https://onev1-gin-production-sn3e.onrender.com/';
const MATCH_ID_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)-r([1-9]\d*)-m([1-9]\d*)$/i;

const headers = {
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store, max-age=0, must-revalidate',
  'Content-Type': 'application/json',
};

function json(statusCode, body) {
  return {
    statusCode,
    headers,
    body: JSON.stringify(body),
  };
}

function cleanMatchId(value) {
  const matchId = cleanText(value).toLowerCase();
  return MATCH_ID_RE.test(matchId) ? matchId : '';
}

function tournamentSlugFromMatchId(matchId) {
  const match = cleanMatchId(matchId).match(MATCH_ID_RE);
  return match ? match[1] : '';
}

export function ticketKey(ticket) {
  return `${createHash('sha256').update(ticket).digest('hex')}.json`;
}

function publicPlayer(player) {
  if (!player) return null;

  return {
    id: player.id,
    accountId: player.accountId || '',
    canonicalAccountId: player.canonicalAccountId || player.accountId || '',
    seed: player.seed,
    name: player.name,
    handle: player.handle || '',
  };
}

function findMatch(bracket, matchId) {
  for (const round of bracket?.rounds || []) {
    const match = round.matches.find((item) => item.id === matchId);

    if (match) {
      return { round, match };
    }
  }

  return null;
}

function signupMatchesAccount(signup, account) {
  if (!signup || !account) return false;

  const accountId = cleanText(account.id);
  const canonicalAccountId = accountCanonicalId(account);
  const accountEmail = cleanEmail(account.email);

  if (accountId && cleanText(signup.accountId) === accountId) {
    return true;
  }

  if (canonicalAccountId && cleanText(signup.canonicalAccountId || signup.accountCanonicalId) === canonicalAccountId) {
    return true;
  }

  return Boolean(
    accountEmail
      && (
        cleanEmail(signup.accountEmail) === accountEmail
        || cleanEmail(signup.contactEmail) === accountEmail
      ),
  );
}

function findPlayerSeat(match, account, signup = null) {
  const accountId = cleanText(account?.id);
  const canonicalAccountId = accountCanonicalId(account);
  const signupId = cleanText(signup?.id);
  const accountSeatIndex = match.players.findIndex((player) => {
    return player?.accountId && cleanText(player.accountId) === accountId;
  });

  if (accountSeatIndex === 0 || accountSeatIndex === 1) {
    return accountSeatIndex;
  }

  const canonicalSeatIndex = match.players.findIndex((player) => {
    return canonicalAccountId && cleanText(player?.canonicalAccountId) === canonicalAccountId;
  });

  if (canonicalSeatIndex === 0 || canonicalSeatIndex === 1) {
    return canonicalSeatIndex;
  }

  const signupSeatIndex = match.players.findIndex((player) => {
    return signupId && cleanText(player?.id) === signupId;
  });

  if (signupSeatIndex === 0 || signupSeatIndex === 1) {
    return signupSeatIndex;
  }

  return -1;
}

async function loadTournamentSignups(tournamentSlug) {
  const store = registrationStore();
  const { blobs } = await store.list({ prefix: `${tournamentSlug}/` });
  const signups = await Promise.all(blobs.map((blob) => store.get(blob.key, { type: 'json' })));

  return signups.filter((signup) => activeRegistration(signup) && !isHostSignup(signup));
}

async function findSignupForAccount(tournamentSlug, account) {
  const signups = await loadTournamentSignups(tournamentSlug);
  return signups.find((signup) => signupMatchesAccount(signup, account)) || null;
}

async function loadBracket(tournamentSlug) {
  const store = getStoreWithFallback('tournament-brackets');
  return getJsonWithRetry(store, `${tournamentSlug}.json`);
}

async function saveTicket(ticket, record) {
  const store = getStoreWithFallback('tournament-match-tickets');
  await store.setJSON(ticketKey(ticket), record, {
    metadata: {
      matchId: record.matchId,
      tournamentSlug: record.tournamentSlug,
      accountId: record.accountId,
      accountCanonicalId: record.accountCanonicalId,
      canonicalAccountId: record.canonicalAccountId || record.accountCanonicalId,
      expiresAt: record.expiresAt,
    },
  });
}

async function loadTicket(ticket) {
  const store = getStoreWithFallback('tournament-match-tickets');
  return getJsonWithRetry(store, ticketKey(ticket));
}

async function deleteTicket(ticket) {
  const store = getStoreWithFallback('tournament-match-tickets');
  await store.delete(ticketKey(ticket));
}

export function matchAccessPayload({ bracket, round, match, seatIndex, ticketRecord = null }) {
  const player = match.players[seatIndex];
  const game = normalizeTournamentGame(bracket.gameSlug || ticketRecord?.game || 'spades');

  return {
    ok: true,
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    matchId: match.id,
    game,
    tournamentId: bracket.tournamentSlug,
    tournamentSlug: bracket.tournamentSlug,
    tournamentContext: game === 'spades'
      ? null
      : {
          returnPath: ticketRecord?.tournamentReturnPath || buildTournamentReturnPath(bracket.tournamentSlug),
        },
    bracketStatus: bracket.status,
    round: {
      index: round.index,
      title: round.title,
    },
    match: {
      id: match.id,
      label: match.label,
      status: match.status,
      roomUrl: match.roomUrl,
      players: match.players.map(publicPlayer),
    },
    seatIndex,
    seat: ticketRecord?.seat || tournamentSeat(game, seatIndex),
    roomId: ticketRecord?.roomId || match.id,
    participantIds: match.players.filter(Boolean).map((participant) => participant.id),
    player: publicPlayer(player),
    identity: ticketRecord
      ? {
          accountId: ticketRecord.accountId,
          canonicalAccountId: ticketRecord.canonicalAccountId || ticketRecord.accountCanonicalId || ticketRecord.accountId,
        }
      : null,
    expiresAt: ticketRecord?.expiresAt || null,
  };
}

export async function issueTournamentMatchTicket(event, payload, dependencies = {}) {
  const account = await (dependencies.getAccountFromEvent || getAccountFromEvent)(event);

  if (!account) {
    return json(401, { error: 'Sign in on 1v1 Tournaments before opening this match.' });
  }

  const hostAccount = dependencies.isHostAccount ? dependencies.isHostAccount(account) : isHostAccount(account);
  if (hostAccount) {
    return json(403, {
      error: HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
      code: HOST_ACCOUNT_PLAYER_BLOCK_CODE,
    });
  }

  const matchId = cleanMatchId(payload.matchId);
  const tournamentSlug = cleanText(payload.tournamentSlug) || tournamentSlugFromMatchId(matchId);

  if (!matchId || !tournamentSlug) {
    return json(400, { error: 'Choose a valid tournament match before opening the game.' });
  }

  const tournament = await (dependencies.currentEvent || currentEvent)(tournamentSlug, dependencies.storeFor);
  if (!accountMayView(tournament, account) && tournament?.gameSlug !== 'euchre') return hiddenTournament();
  if (await (dependencies.isHostedTournamentDeleted || isHostedTournamentDeleted)(tournamentSlug)) {
    return json(410, {
      error: 'This tournament has been deleted and cannot issue new Play Match access.',
      code: 'tournament_deleted',
    });
  }

  const bracket = await (dependencies.loadBracket || (isPrivateEvent(tournament) ? privateAssignmentBracket : loadBracket))(tournamentSlug);
  const matchLookup = findMatch(bracket, matchId);
  if (!accountMayView(tournament, account) && !assignedPilotSeat(tournament, matchLookup?.match, account)) {
    return hiddenTournament();
  }

  if (!bracket || !matchLookup) {
    return json(404, { error: 'That match was not found in this bracket.' });
  }

  const { round, match } = matchLookup;
  const game = normalizeTournamentGame(bracket.gameSlug || 'spades');

  if (bracket.euchreLeagueAssignment) {
    const { assertEuchreLeagueTicketAccess } = await import('./_euchre-league-games.mjs');
    await assertEuchreLeagueTicketAccess(bracket, account, dependencies);
  }

  if (match.status === 'final') {
    return json(409, { error: 'This match already has a final result.' });
  }

  assertTournamentMatchNotRevoked(await (dependencies.loadTournamentMatchRevocation || loadTournamentMatchRevocation)(matchId));

  const readyPlayers = match.players.filter(Boolean);

  if (readyPlayers.length !== 2) {
    return json(409, { error: 'This match is not ready yet.' });
  }

  let signup = null;
  let seatIndex = findPlayerSeat(match, account);

  if (seatIndex === -1) {
    signup = await (dependencies.findSignupForAccount || findSignupForAccount)(tournamentSlug, account);
    seatIndex = findPlayerSeat(match, account, signup);
  }

  if (seatIndex === -1) {
    return json(403, { error: 'This account is not assigned to that match.' });
  }

  const now = dependencies.clock ? new Date(dependencies.clock()).getTime() : Date.now();
  const ticket = randomBytes(32).toString('base64url');
  let launchUrl;

  try {
    launchUrl = buildTournamentLaunchUrl({
      game,
      matchId,
      ticket,
      tournamentSlug,
      spadesBaseUrl: dependencies.spadesBaseUrl ?? SPADES_MATCH_BASE_URL,
      euchreBaseUrl: dependencies.euchreBaseUrl ?? EUCHRE_MATCH_BASE_URL,
      ginBaseUrl: dependencies.ginBaseUrl ?? GIN_MATCH_BASE_URL,
    });
  } catch (error) {
    if (error instanceof TournamentGameContractError) {
      return json(error.statusCode, { error: error.message, code: error.code });
    }

    throw error;
  }

  const record = {
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    game,
    tournamentId: tournamentSlug,
    matchId,
    tournamentSlug,
    accountId: account.id,
    accountCanonicalId: accountCanonicalId(account),
    canonicalAccountId: accountCanonicalId(account),
    accountEmail: account.email,
    signupId: signup?.id || '',
    playerId: match.players[seatIndex].id,
    seatIndex,
    seat: tournamentSeat(game, seatIndex),
    roomId: match.id,
    tournamentReturnPath: game === 'spades' ? '' : buildTournamentReturnPath(tournamentSlug),
    participantIds: match.players.filter(Boolean).map((participant) => participant.id),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TOURNAMENT_MATCH_TICKET_TTL_MS).toISOString(),
  };

  await (dependencies.saveTicket || saveTicket)(ticket, record);

  return json(201, {
    ...matchAccessPayload({ bracket, round, match, seatIndex, ticketRecord: record }),
    account: publicAccount(account),
    ticket,
    roomUrl: launchUrl,
  });
}

async function verifiedSpadesAccess(record, player, access, accountStore) {
  const username = await getBoundPlayerUsername({
    email: record.accountEmail,
    accountId: record.accountId,
    canonicalAccountId: access.canonicalAccountId,
  }, { store: accountStore });
  if (!username || username === 'guest' || /^guest_?(?:[a-f0-9]{4,}|player)$/.test(username)) {
    return json(403, { error: 'This ticket requires a verified player username.', code: 'invalid_username' });
  }

  // Spades rejects mixed identities. Allowlist browser fields so neither the
  // private account binding nor the other participant's record is returned.
  return json(200, {
    ok: true,
    protocolVersion: SHARED_IDENTITY_PROTOCOL_VERSION,
    matchId: record.matchId,
    tournamentSlug: record.tournamentSlug,
    seatIndex: access.seatIndex,
    player: {
      id: player.id,
      seed: player.seed,
      player: { contractVersion: SPADES_USERNAME_CONTRACT_VERSION, username },
    },
    expiresAt: record.expiresAt,
  });
}

async function verifyTicket(payload, dependencies) {
  const ticket = cleanText(payload.ticket);
  const requestedMatchId = cleanMatchId(payload.matchId);

  if (!ticket) {
    return json(401, { error: 'Open this match from 1v1 Tournaments to get a player ticket.' });
  }

  const record = await (dependencies.loadTicket || loadTicket)(ticket);

  if (!record) {
    return json(401, { error: 'This match ticket was not found. Open the match from 1v1 Tournaments again.' });
  }

  // A previously issued ticket must stop working when the event grant is revoked.
  const tournament = await (dependencies.currentEvent || currentEvent)(record.tournamentSlug, dependencies.storeFor);

  // A ticket may be verified without a live Hub session. Re-check the
  // immutable ticket identity so an older host-issued ticket cannot bypass
  // the player-admission boundary after host approval is configured.
  if (isHostAccount({ id: record.accountId, email: record.accountEmail })) {
    return json(403, {
      error: HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
      code: HOST_ACCOUNT_PLAYER_BLOCK_CODE,
    });
  }

  assertTournamentMatchNotRevoked(await (dependencies.loadTournamentMatchRevocation || loadTournamentMatchRevocation)(record.matchId));

  const bracket = await (dependencies.loadBracket || (isPrivateEvent(tournament) ? privateAssignmentBracket : loadBracket))(record.tournamentSlug);
  const matchLookup = findMatch(bracket, record.matchId);
  if (isPrivateEvent(tournament) && !privateMember(record.tournamentSlug, record.canonicalAccountId || record.accountId)
    && !assignedPilotSeat(tournament, matchLookup?.match, { id:record.accountId, canonicalAccountId:record.canonicalAccountId })) {
    return hiddenTournament();
  }

  if (!bracket || !matchLookup) {
    return json(404, { error: 'That match was not found in this bracket.' });
  }

  const { round, match } = matchLookup;
  if (bracket.euchreLeagueAssignment) {
    const { assertEuchreLeagueTicketAccess } = await import('./_euchre-league-games.mjs');
    await assertEuchreLeagueTicketAccess(bracket, { id: record.accountId, canonicalAccountId: record.canonicalAccountId }, { allowPaused: true });
  }
  const seatIndex = Number(record.seatIndex);
  const player = seatIndex === 0 || seatIndex === 1 ? match.players[seatIndex] : null;

  try {
    const access = assertTournamentTicketAccess({
      record,
      bracket,
      match,
      player,
      request: {
        matchId: requestedMatchId,
        game: payload.game,
        canonicalAccountId: payload.canonicalAccountId,
        seat: payload.seat,
      },
    });
    if (access.game === 'spades') {
      return verifiedSpadesAccess(record, player, access, dependencies.accountStore);
    }
  } catch (error) {
    if (error instanceof TournamentGameContractError) {
      if (error.code === 'expired_ticket') {
        await (dependencies.deleteTicket || deleteTicket)(ticket).catch(() => {});
      }

      return json(error.statusCode, { error: error.message, code: error.code });
    }

    throw error;
  }

  return json(200, matchAccessPayload({ bracket, round, match, seatIndex, ticketRecord: record }));
}

export async function handleTournamentMatchAccessEvent(event, dependencies = {}) {
  if (event.httpMethod === 'OPTIONS') {
    return json(204, {});
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use POST to issue or verify match access.' });
  }

  let payload;

  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Match access payload must be valid JSON.' });
  }

  try {
    if (payload.action === 'issue-ticket') {
      return await issueTournamentMatchTicket(event, payload, dependencies);
    }

    if (payload.action === 'verify-ticket') {
      return await verifyTicket(payload, dependencies);
    }

    return json(400, { error: 'Choose a supported match access action.' });
  } catch (error) {
    if (error instanceof TournamentGameContractError) return json(error.statusCode, { error: error.message, code: error.code });
    console.error('Tournament match access failed', error);
    return json(500, { error: 'Match access is not available yet.' });
  }
}

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handleTournamentMatchAccessEvent);
}
