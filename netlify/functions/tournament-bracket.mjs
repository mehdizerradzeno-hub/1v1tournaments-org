import { guardResponse } from './_registration-guard.mjs';
import { registrationStore } from './_standard-registration.mjs';
import { hiddenTournament, mayViewSlug } from './_tournament-access.mjs';
import { getStore } from '@netlify/blobs';
import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';

import {
  getAdminToken,
  getBearerToken,
  isHostSignup,
  requireTournamentAdmin,
} from './_host-auth.mjs';
import {
  isHostedTournamentDeleted,
  loadHostedTournament,
} from './_tournament-events-utils.mjs';
import { siteData } from '../../src/lib/siteData.js';
import { canGenerateTournamentMode, getTournamentMode } from '../../src/lib/tournamentModes.js';
import { normalizeCheckInLeadMinutes } from '../../src/lib/tournamentSettings.js';
import {
  TOURNAMENT_GAME_PROTOCOL_VERSION,
  TournamentGameContractError,
  normalizeTournamentGame,
  normalizeTournamentResultCallback,
} from './_tournament-game-contract.mjs';
import {
  LinkedLeagueResultError,
  syncLinkedLeagueTournamentResult,
  validateLinkedLeagueTournamentSetup,
} from './_linked-league-result.mjs';

const SPADES_MATCH_BASE_URL = 'https://1v1spades.com/match';

const headers = {
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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

function getMatchResultToken() {
  // An authoritative game callback must never silently fall back to the
  // broader host-admin credential. A missing dedicated game token is a
  // configuration error and must fail closed until explicitly provisioned.
  return String(process.env.TOURNAMENT_MATCH_RESULT_TOKEN || '').trim();
}

function getStoreWithFallback(name) {
  const siteID = process.env.BLOBS_SITE_ID || process.env.NETLIFY_SITE_ID;
  const token = process.env.BLOBS_TOKEN || process.env.NETLIFY_AUTH_TOKEN;

  if (siteID && token) {
    return getStore({ name, siteID, token });
  }

  return getStore(name);
}

function cleanText(value) {
  return String(value || '').trim();
}

function getTournamentSlug(event, payload = {}) {
  const explicitSlug = cleanText(event.queryStringParameters?.slug || payload.tournamentSlug);

  if (explicitSlug) {
    return explicitSlug;
  }

  const matchId = cleanText(event.queryStringParameters?.matchId || payload.matchId);
  const match = matchId.match(/^(.+)-r\d+-m\d+$/);

  return match ? match[1] : '';
}

function nextPowerOfTwo(value) {
  let power = 1;

  while (power < value) {
    power *= 2;
  }

  return power;
}

function roundName(index, totalRounds) {
  if (index === totalRounds) return 'Final';
  if (index === totalRounds - 1) return 'Semifinals';
  if (index === totalRounds - 2) return 'Quarterfinals';
  return `Round ${index}`;
}

function publicParticipant(signup, index) {
  return {
    id: signup.id,
    accountId: signup.accountId || '',
    canonicalAccountId: signup.canonicalAccountId || signup.accountCanonicalId || signup.accountId || '',
    seed: index + 1,
    name: signup.playerName,
    handle: signup.playerHandle || '',
  };
}

function adminParticipant(signup, index) {
  return {
    ...publicParticipant(signup, index),
    accountEmail: signup.accountEmail || '',
    contactEmail: signup.contactEmail,
    notes: signup.notes || '',
  };
}

function roomUrl(tournamentSlug, roundIndex, matchIndex, gameSlug = 'spades') {
  if (normalizeTournamentGame(gameSlug) !== 'spades') {
    return '';
  }

  return `${SPADES_MATCH_BASE_URL}/${tournamentSlug}-r${roundIndex}-m${matchIndex}`;
}

function pairSlots(participants, size) {
  const pairs = [];
  let participantIndex = 0;
  let remainingByes = size - participants.length;

  while (participantIndex < participants.length) {
    const first = participants[participantIndex] || null;
    participantIndex += 1;

    if (remainingByes > 0) {
      pairs.push([first, null]);
      remainingByes -= 1;
    } else {
      pairs.push([first, participants[participantIndex] || null]);
      participantIndex += 1;
    }
  }

  return pairs;
}

export function findMatch(bracket, matchId) {
  for (const round of bracket.rounds) {
    const match = round.matches.find((item) => item.id === matchId);

    if (match) {
      return match;
    }
  }

  return null;
}

function getPlayerName(player) {
  if (!player) return 'TBD';
  return player.handle ? `${player.name} (${player.handle})` : player.name;
}

function markReadyIfFilled(match) {
  const filledPlayers = match.players.filter(Boolean);

  if (filledPlayers.length === 2 && match.status === 'pending') {
    match.status = 'ready';
  }
}

function placePlayerInMatch(bracket, matchId, slot, player) {
  const nextMatch = findMatch(bracket, matchId);

  if (!nextMatch || !player) {
    return null;
  }

  nextMatch.players[slot] = player;
  markReadyIfFilled(nextMatch);

  return nextMatch;
}

export function setMatchWinner(bracket, match, player) {
  if (match.status === 'final') {
    return;
  }

  if (bracket.format === 'three-player-two-life') {
    setThreePlayerTwoLifeMatchWinner(bracket, match, player);
    return;
  }

  const winnerSlot = match.players.findIndex((candidate) => candidate?.id === player.id);
  const loser = match.players.find((candidate) => candidate && candidate.id !== player.id) || null;

  match.winnerId = player.id;
  match.winnerName = getPlayerName(player);
  match.status = 'final';

  if (match.nextMatchId) {
    placePlayerInMatch(bracket, match.nextMatchId, match.nextSlot, player);
  }

  if (match.loserNextMatchId && loser) {
    placePlayerInMatch(bracket, match.loserNextMatchId, match.loserNextSlot, loser);
  }

  if (match.resetMatchId && winnerSlot === match.resetOnWinnerSlot) {
    placePlayerInMatch(bracket, match.resetMatchId, 0, match.players[0]);
    placePlayerInMatch(bracket, match.resetMatchId, 1, match.players[1]);
    return;
  }

  if (!match.nextMatchId && (!match.resetMatchId || winnerSlot !== match.resetOnWinnerSlot)) {
    bracket.status = 'complete';
    bracket.winner = {
      id: player.id,
      name: getPlayerName(player),
    };
  }
}

function getThreePlayerStandings(bracket) {
  if (Array.isArray(bracket.standings) && bracket.standings.length) {
    return bracket.standings;
  }

  bracket.standings = bracket.participants.map((participant) => ({
    id: participant.id,
    name: getPlayerName(participant),
    lives: 2,
    status: 'alive',
  }));

  return bracket.standings;
}

function setThreePlayerTwoLifeMatchWinner(bracket, match, player) {
  const loser = match.players.find((candidate) => candidate && candidate.id !== player.id) || null;
  const standings = getThreePlayerStandings(bracket);
  const loserStanding = standings.find((standing) => standing.id === loser?.id);

  match.winnerId = player.id;
  match.winnerName = getPlayerName(player);
  match.loserId = loser?.id || null;
  match.loserName = loser ? getPlayerName(loser) : '';
  match.status = 'final';

  if (loserStanding) {
    loserStanding.lives = Math.max(loserStanding.lives - 1, 0);
    loserStanding.status = loserStanding.lives > 0 ? 'alive' : 'out';
  }

  bracket.standings = standings.sort((left, right) => {
    if (right.lives !== left.lives) return right.lives - left.lives;
    return left.name.localeCompare(right.name);
  });

  const alivePlayers = bracket.participants.filter((participant) =>
    standings.some((standing) => standing.id === participant.id && standing.lives > 0),
  );

  if (alivePlayers.length === 1) {
    bracket.status = 'complete';
    bracket.winner = {
      id: alivePlayers[0].id,
      name: getPlayerName(alivePlayers[0]),
    };
    return;
  }

  const nextMatch = bracket.rounds
    .flatMap((round) => round.matches)
    .find((candidate) => candidate.status === 'pending' && candidate.players.every((candidatePlayer) => !candidatePlayer));

  if (!nextMatch) {
    return;
  }

  const sittingPlayer = alivePlayers.find((participant) =>
    !match.players.some((matchPlayer) => matchPlayer?.id === participant.id),
  );
  const opponent = sittingPlayer
    ? (loser && loserStanding?.lives > 0 ? loser : player)
    : alivePlayers[0];
  const firstPlayer = sittingPlayer || alivePlayers[0];
  const secondPlayer = opponent?.id === firstPlayer?.id
    ? alivePlayers.find((participant) => participant.id !== firstPlayer.id)
    : opponent;

  nextMatch.players = [firstPlayer || null, secondPlayer || null];
  markReadyIfFilled(nextMatch);
}

function initializeByes(bracket) {
  bracket.rounds[0]?.matches.forEach((match) => {
    const players = match.players.filter(Boolean);

    if (players.length === 2) {
      match.status = 'ready';
    }

    if (players.length === 1) {
      setMatchWinner(bracket, match, players[0]);
    }
  });
}

export function buildBracket({ tournamentSlug, signups, includeAdminFields = false, gameSlug = 'spades' }) {
  const normalizedGame = normalizeTournamentGame(gameSlug);
  const sortedSignups = [...signups].sort((left, right) => {
    const leftDate = new Date(left.createdAt || 0).getTime();
    const rightDate = new Date(right.createdAt || 0).getTime();
    return leftDate - rightDate;
  });
  const participants = sortedSignups.map(includeAdminFields ? adminParticipant : publicParticipant);
  const bracketSize = nextPowerOfTwo(Math.max(participants.length, 2));
  const totalRounds = Math.log2(bracketSize);
  const rounds = [];

  for (let roundIndex = 1; roundIndex <= totalRounds; roundIndex += 1) {
    const matchCount = bracketSize / 2 ** roundIndex;
    rounds.push({
      index: roundIndex,
      title: roundName(roundIndex, totalRounds),
      matches: Array.from({ length: matchCount }, (_, matchOffset) => {
        const matchIndex = matchOffset + 1;
        const id = `${tournamentSlug}-r${roundIndex}-m${matchIndex}`;
        const nextMatchIndex = Math.ceil(matchIndex / 2);
        const nextMatchId = roundIndex < totalRounds
          ? `${tournamentSlug}-r${roundIndex + 1}-m${nextMatchIndex}`
          : null;

        return {
          id,
          label: `Match ${matchIndex}`,
          roundIndex,
          matchIndex,
          status: 'pending',
          players: [null, null],
          winnerId: null,
          winnerName: '',
          nextMatchId,
          nextSlot: matchIndex % 2 === 1 ? 0 : 1,
          roomUrl: roomUrl(tournamentSlug, roundIndex, matchIndex, normalizedGame),
        };
      }),
    });
  }

  const firstRoundPairs = pairSlots(participants, bracketSize);
  firstRoundPairs.forEach((players, index) => {
    rounds[0].matches[index].players = players;
  });

  const now = new Date().toISOString();
  const bracket = {
    tournamentSlug,
    status: 'published',
    format: 'single-elimination',
    gameSlug: normalizedGame,
    matchBaseUrl: normalizedGame === 'spades' ? SPADES_MATCH_BASE_URL : '',
    participantCount: participants.length,
    participants,
    rounds,
    winner: null,
    createdAt: now,
    updatedAt: now,
  };

  initializeByes(bracket);

  return bracket;
}

export function buildFourPlayerDoubleEliminationBracket({ tournamentSlug, signups, includeAdminFields = false, gameSlug = 'spades' }) {
  const normalizedGame = normalizeTournamentGame(gameSlug);
  const sortedSignups = [...signups].sort((left, right) => {
    const leftDate = new Date(left.createdAt || 0).getTime();
    const rightDate = new Date(right.createdAt || 0).getTime();
    return leftDate - rightDate;
  });
  const participants = sortedSignups.slice(0, 4).map(includeAdminFields ? adminParticipant : publicParticipant);

  if (participants.length !== 4) {
    throw new Error('4-Man Double Elimination requires exactly four registered players.');
  }

  const match = ({ id, label, roundIndex, matchIndex, players = [null, null], nextMatchId = null, nextSlot = null, loserNextMatchId = null, loserNextSlot = null, resetMatchId = null, resetOnWinnerSlot = null }) => ({
    id,
    label,
    roundIndex,
    matchIndex,
    status: players.filter(Boolean).length === 2 ? 'ready' : 'pending',
    players,
    winnerId: null,
    winnerName: '',
    nextMatchId,
    nextSlot,
    loserNextMatchId,
    loserNextSlot,
    resetMatchId,
    resetOnWinnerSlot,
    roomUrl: roomUrl(tournamentSlug, roundIndex, matchIndex, normalizedGame),
  });

  const rounds = [
    {
      index: 1,
      title: 'Winners Round 1',
      matches: [
        match({
          id: `${tournamentSlug}-r1-m1`,
          label: 'Winners Match 1',
          roundIndex: 1,
          matchIndex: 1,
          players: [participants[0], participants[1]],
          nextMatchId: `${tournamentSlug}-r2-m1`,
          nextSlot: 0,
          loserNextMatchId: `${tournamentSlug}-r2-m2`,
          loserNextSlot: 0,
        }),
        match({
          id: `${tournamentSlug}-r1-m2`,
          label: 'Winners Match 2',
          roundIndex: 1,
          matchIndex: 2,
          players: [participants[2], participants[3]],
          nextMatchId: `${tournamentSlug}-r2-m1`,
          nextSlot: 1,
          loserNextMatchId: `${tournamentSlug}-r2-m2`,
          loserNextSlot: 1,
        }),
      ],
    },
    {
      index: 2,
      title: 'Winners Final + Losers Round 1',
      matches: [
        match({
          id: `${tournamentSlug}-r2-m1`,
          label: 'Winners Final',
          roundIndex: 2,
          matchIndex: 1,
          nextMatchId: `${tournamentSlug}-r4-m1`,
          nextSlot: 0,
          loserNextMatchId: `${tournamentSlug}-r3-m1`,
          loserNextSlot: 1,
        }),
        match({
          id: `${tournamentSlug}-r2-m2`,
          label: 'Losers Round 1',
          roundIndex: 2,
          matchIndex: 2,
          nextMatchId: `${tournamentSlug}-r3-m1`,
          nextSlot: 0,
        }),
      ],
    },
    {
      index: 3,
      title: 'Losers Final',
      matches: [
        match({
          id: `${tournamentSlug}-r3-m1`,
          label: 'Losers Final',
          roundIndex: 3,
          matchIndex: 1,
          nextMatchId: `${tournamentSlug}-r4-m1`,
          nextSlot: 1,
        }),
      ],
    },
    {
      index: 4,
      title: 'Grand Final',
      matches: [
        match({
          id: `${tournamentSlug}-r4-m1`,
          label: 'Grand Final',
          roundIndex: 4,
          matchIndex: 1,
          resetMatchId: `${tournamentSlug}-r5-m1`,
          resetOnWinnerSlot: 1,
        }),
      ],
    },
    {
      index: 5,
      title: 'Reset Final',
      matches: [
        match({
          id: `${tournamentSlug}-r5-m1`,
          label: 'Reset Final',
          roundIndex: 5,
          matchIndex: 1,
        }),
      ],
    },
  ];

  const now = new Date().toISOString();

  return {
    tournamentSlug,
    status: 'published',
    format: 'four-player-double-elimination',
    gameSlug: normalizedGame,
    matchBaseUrl: normalizedGame === 'spades' ? SPADES_MATCH_BASE_URL : '',
    participantCount: participants.length,
    participants,
    rounds,
    winner: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildThreePlayerTwoLifeBracket({ tournamentSlug, signups, includeAdminFields = false, gameSlug = 'spades' }) {
  const normalizedGame = normalizeTournamentGame(gameSlug);
  const sortedSignups = [...signups].sort((left, right) => {
    const leftDate = new Date(left.createdAt || 0).getTime();
    const rightDate = new Date(right.createdAt || 0).getTime();
    return leftDate - rightDate;
  });
  const participants = sortedSignups.slice(0, 3).map(includeAdminFields ? adminParticipant : publicParticipant);

  if (participants.length !== 3) {
    throw new Error('3-Man Two-Life requires exactly three registered players.');
  }

  const match = ({ id, label, roundIndex, matchIndex, players = [null, null] }) => ({
    id,
    label,
    roundIndex,
    matchIndex,
    status: players.filter(Boolean).length === 2 ? 'ready' : 'pending',
    players,
    winnerId: null,
    winnerName: '',
    loserId: null,
    loserName: '',
    nextMatchId: null,
    nextSlot: null,
    roomUrl: roomUrl(tournamentSlug, roundIndex, matchIndex, normalizedGame),
  });

  const rounds = [
    {
      index: 1,
      title: 'Opening Rotation',
      matches: [
        match({
          id: `${tournamentSlug}-r1-m1`,
          label: 'Match 1',
          roundIndex: 1,
          matchIndex: 1,
          players: [participants[0], participants[1]],
        }),
        match({
          id: `${tournamentSlug}-r1-m2`,
          label: 'Match 2',
          roundIndex: 1,
          matchIndex: 2,
        }),
      ],
    },
    {
      index: 2,
      title: 'Lives Round',
      matches: [
        match({
          id: `${tournamentSlug}-r2-m1`,
          label: 'Match 3',
          roundIndex: 2,
          matchIndex: 1,
        }),
        match({
          id: `${tournamentSlug}-r2-m2`,
          label: 'Match 4',
          roundIndex: 2,
          matchIndex: 2,
        }),
      ],
    },
    {
      index: 3,
      title: 'Last Life Final',
      matches: [
        match({
          id: `${tournamentSlug}-r3-m1`,
          label: 'Match 5',
          roundIndex: 3,
          matchIndex: 1,
        }),
      ],
    },
  ];
  const now = new Date().toISOString();

  return {
    tournamentSlug,
    status: 'published',
    format: 'three-player-two-life',
    gameSlug: normalizedGame,
    matchBaseUrl: normalizedGame === 'spades' ? SPADES_MATCH_BASE_URL : '',
    participantCount: participants.length,
    participants,
    standings: participants.map((participant) => ({
      id: participant.id,
      name: getPlayerName(participant),
      lives: 2,
      status: 'alive',
    })),
    rounds,
    winner: null,
    createdAt: now,
    updatedAt: now,
  };
}

async function loadTournamentSignups(tournamentSlug) {
  const store = registrationStore();
  const { blobs } = await store.list({ prefix: `${tournamentSlug}/` });
  const signups = await Promise.all(blobs.map((blob) => store.get(blob.key, { type: 'json' })));

  return signups.filter((signup) => signup && !isHostSignup(signup) && signup.category !== 'backup' && !['withdrawn', 'removed', 'absent'].includes(signup.status));
}

function publicBracketPlayer(player) {
  if (!player) return null;

  // `id` is a bracket-local participant reference. Canonical account IDs,
  // game account IDs, email addresses, and other identity bindings never
  // belong in a browser-readable bracket response.
  return {
    id: player.id,
    seed: player.seed,
    name: player.name,
    handle: player.handle || '',
  };
}

function publicCompletion(completion) {
  if (!completion || typeof completion !== 'object') return null;

  const scores = completion.scores && typeof completion.scores === 'object'
    ? Object.fromEntries(Object.entries(completion.scores)
      .filter(([, value]) => Number.isFinite(Number(value)))
      .map(([seat, value]) => [cleanText(seat).slice(0, 32), Number(value)]))
    : null;

  return {
    ...(scores && Object.keys(scores).length ? { scores } : {}),
    ...(completion.forfeit === true ? { forfeit: true } : {}),
    ...(cleanText(completion.forfeitReason) ? { forfeitReason: cleanText(completion.forfeitReason).slice(0, 160) } : {}),
    ...(cleanText(completion.completedAt) ? { completedAt: cleanText(completion.completedAt).slice(0, 64) } : {}),
  };
}

function publicMatch(match) {
  return {
    id: match.id,
    label: match.label,
    roundIndex: match.roundIndex,
    matchIndex: match.matchIndex,
    status: match.status,
    players: (match.players || []).map(publicBracketPlayer),
    winnerId: match.winnerId || null,
    winnerName: match.winnerName || '',
    loserId: match.loserId || null,
    loserName: match.loserName || '',
    nextMatchId: match.nextMatchId || null,
    nextSlot: Number.isInteger(match.nextSlot) ? match.nextSlot : null,
    loserNextMatchId: match.loserNextMatchId || null,
    loserNextSlot: Number.isInteger(match.loserNextSlot) ? match.loserNextSlot : null,
    resetMatchId: match.resetMatchId || null,
    resetOnWinnerSlot: Number.isInteger(match.resetOnWinnerSlot) ? match.resetOnWinnerSlot : null,
    roomUrl: match.roomUrl || '',
    ...(match.completion ? { completion: publicCompletion(match.completion) } : {}),
  };
}

function publicStanding(standing) {
  return {
    id: standing.id,
    name: standing.name,
    lives: Number.isInteger(standing.lives) ? standing.lives : null,
    status: standing.status || '',
  };
}

function publicWinner(winner) {
  if (!winner) return null;
  return {
    id: winner.id,
    name: winner.name,
    ...(winner.handle ? { handle: winner.handle } : {}),
  };
}

export function publicBracket(bracket) {
  if (!bracket) return null;

  return {
    tournamentSlug: bracket.tournamentSlug,
    status: bracket.status,
    format: bracket.format,
    gameSlug: bracket.gameSlug,
    matchBaseUrl: bracket.matchBaseUrl || '',
    participantCount: bracket.participantCount,
    participants: (bracket.participants || []).map(publicBracketPlayer),
    standings: (bracket.standings || []).map(publicStanding),
    rounds: (bracket.rounds || []).map((round) => ({
      index: round.index,
      title: round.title,
      matches: (round.matches || []).map(publicMatch),
    })),
    winner: publicWinner(bracket.winner),
    createdAt: bracket.createdAt,
    updatedAt: bracket.updatedAt,
  };
}

export function publicMatchDetails(bracket, matchId) {
  if (!bracket) {
    return null;
  }

  for (const round of bracket.rounds) {
    const match = round.matches.find((item) => item.id === matchId);

    if (match) {
      return {
        tournamentSlug: bracket.tournamentSlug,
        bracketStatus: bracket.status,
        gameSlug: bracket.gameSlug,
        round: {
          index: round.index,
          title: round.title,
        },
        match: publicMatch(match),
      };
    }
  }

  return null;
}

async function loadBracket(tournamentSlug) {
  const store = getStoreWithFallback('tournament-brackets');
  return store.get(`${tournamentSlug}.json`, { type: 'json' });
}

async function loadBracketWithMetadata(tournamentSlug) {
  const store = getStoreWithFallback('tournament-brackets');
  const result = await store.getWithMetadata(`${tournamentSlug}.json`, { type: 'json' });

  if (!result) {
    return null;
  }

  return {
    bracket: result.data,
    etag: result.etag,
  };
}

async function saveBracket(bracket, options = {}) {
  const store = getStoreWithFallback('tournament-brackets');
  const updatedBracket = {
    ...bracket,
    updatedAt: new Date().toISOString(),
  };

  const writeResult = await store.set(`${bracket.tournamentSlug}.json`, JSON.stringify(updatedBracket), {
    metadata: {
      tournamentSlug: bracket.tournamentSlug,
      status: updatedBracket.status,
      updatedAt: updatedBracket.updatedAt,
    },
    ...options,
  });

  if (writeResult.modified === false) {
    return { modified: false };
  }

  return updatedBracket;
}

async function loadTournamentMode(tournamentSlug) {
  const hostedTournament = await loadHostedTournament(tournamentSlug);
  const seededTournament = siteData.tournaments.find((tournament) => tournament.slug === tournamentSlug) || null;

  return getTournamentMode(hostedTournament?.mode || seededTournament?.mode);
}

async function loadTournamentForBracket(tournamentSlug) {
  const hostedTournament = await loadHostedTournament(tournamentSlug);
  const seededTournament = siteData.tournaments.find((tournament) => tournament.slug === tournamentSlug) || null;

  return hostedTournament ? { ...(seededTournament || {}), ...hostedTournament } : seededTournament;
}

export function checkInOpenStatus(tournament, now = new Date()) {
  const startDate = new Date(tournament?.date);

  if (Number.isNaN(startDate.getTime())) {
    return { open: true };
  }

  const leadMinutes = normalizeCheckInLeadMinutes(tournament?.checkInLeadMinutes);
  const opensAt = new Date(startDate.getTime() - leadMinutes * 60 * 1000);

  if (opensAt.getTime() <= now.getTime()) {
    return { open: true, opensAt };
  }

  return {
    open: false,
    opensAt,
    error: `Check-in has not opened yet. Bracket generation opens at ${opensAt.toLocaleString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      month: 'short',
      day: 'numeric',
      timeZone: tournament?.timeZone || 'America/New_York',
      timeZoneName: 'short',
    })}.`,
  };
}

async function deleteBracket(tournamentSlug) {
  const store = getStoreWithFallback('tournament-brackets');
  await store.delete(`${tournamentSlug}.json`);
}

async function reportWinnerWithRetry(tournamentSlug, matchId, winnerId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const loaded = await loadBracketWithMetadata(tournamentSlug);

    if (!loaded) {
      return { error: json(404, { error: 'Generate a bracket before reporting winners.' }) };
    }
    if (loaded.bracket.euchreLeagueAssignment) {
      return { error: json(403, { error: 'League games require authoritative results.', code: 'authoritative_results_only' }) };
    }

    const match = findMatch(loaded.bracket, matchId);

    if (!match) {
      return { error: json(404, { error: 'That match was not found in this bracket.' }) };
    }

    const winner = match.players.find((player) => player?.id === winnerId);

    if (!winner) {
      return { error: json(400, { error: 'Choose one of the players in this match as the winner.' }) };
    }

    setMatchWinner(loaded.bracket, match, winner);
    const savedBracket = await saveBracket(loaded.bracket, { onlyIfMatch: loaded.etag });

    if (savedBracket.modified !== false) {
      return { bracket: savedBracket };
    }
  }

  return { error: json(409, { error: 'The bracket changed while saving this result. Try reporting the winner again.' }) };
}

export function applyAuthoritativeTournamentResult(bracket, result, now = new Date()) {
  const game = normalizeTournamentGame(bracket?.gameSlug || 'spades');

  if (game !== result.game) {
    throw new TournamentGameContractError(409, 'This result belongs to a different game.', 'wrong_game');
  }

  const match = findMatch(bracket, result.matchId);

  if (!match) {
    throw new TournamentGameContractError(404, 'That match was not found in this bracket.', 'match_not_found');
  }

  const winner = match.players.find((player) => player?.id === result.winnerParticipantId);

  if (!winner) {
    throw new TournamentGameContractError(400, 'The winner is not assigned to this match.', 'wrong_player');
  }

  const winnerCanonicalAccountId = cleanText(winner.canonicalAccountId || winner.accountId);

  if (winnerCanonicalAccountId !== result.winnerCanonicalAccountId) {
    throw new TournamentGameContractError(403, 'The winner identity does not match the bracket assignment.', 'wrong_identity');
  }

  if (match.status === 'final') {
    const completion = match.completion;
    const sameCompletion = completion
      && completion.completionId === result.completionId
      && completion.winnerParticipantId === result.winnerParticipantId
      && completion.winnerCanonicalAccountId === result.winnerCanonicalAccountId
      && JSON.stringify(completion.scores) === JSON.stringify(result.scores)
      && completion.forfeit === result.forfeit
      && completion.forfeitReason === result.forfeitReason;
    if (match.winnerId === winner.id && sameCompletion) {
      return { duplicate: true, match };
    }

    throw new TournamentGameContractError(409, 'This match already has a different final result.', 'conflicting_result');
  }

  setMatchWinner(bracket, match, winner);
  match.completion = {
    protocolVersion: result.protocolVersion,
    game: result.game,
    completionId: result.completionId,
    winnerParticipantId: result.winnerParticipantId,
    winnerCanonicalAccountId: result.winnerCanonicalAccountId,
    scores: result.scores,
    forfeit: result.forfeit,
    forfeitReason: result.forfeitReason,
    completedAt: now.toISOString(),
  };

  return { duplicate: false, match };
}

function linkedLeagueError(error) {
  if (error instanceof LinkedLeagueResultError) {
    return json(error.statusCode, { error: error.message, code: error.code });
  }

  return json(503, {
    error: 'The linked league result could not be recorded. The game may retry this completion safely.',
    code: 'league_result_sync_unavailable',
  });
}

async function syncLinkedLeagueResult(tournamentSlug, result, tournamentMatch, options = {}) {
  const tournament = await (options.loadTournamentForBracket || loadTournamentForBracket)(tournamentSlug);
  return (options.syncLinkedLeagueTournamentResult || syncLinkedLeagueTournamentResult)(
    { tournament, tournamentMatch, result },
  );
}

export async function reportAuthoritativeResultWithRetry(tournamentSlug, result, options = {}) {
  const loadBracketWithMetadataForResult = options.loadBracketWithMetadata || loadBracketWithMetadata;
  const saveBracketForResult = options.saveBracket || saveBracket;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const loaded = await loadBracketWithMetadataForResult(tournamentSlug);

    if (!loaded) {
      return { error: json(404, { error: 'Generate a bracket before reporting results.' }) };
    }

    let applied;

    try {
      if (loaded.bracket.euchreLeagueAssignment) {
        const validate = options.validateEuchreLeagueGameCompletion
          || (await import('./_euchre-league-games.mjs')).validateEuchreLeagueGameCompletion;
        await validate({ bracket: loaded.bracket, result });
      }
      applied = applyAuthoritativeTournamentResult(loaded.bracket, result);
    } catch (error) {
      if (error instanceof TournamentGameContractError) {
        return { error: json(error.statusCode, { error: error.message, code: error.code }) };
      }

      throw error;
    }

    if (applied.duplicate) {
      try {
        const leagueSync = await syncLinkedLeagueResult(
          tournamentSlug,
          result,
          applied.match,
          options,
        );
        return { bracket: loaded.bracket, duplicate: true, leagueSync };
      } catch (error) {
        return { error: linkedLeagueError(error) };
      }
    }

    const savedBracket = await saveBracketForResult(loaded.bracket, { onlyIfMatch: loaded.etag });

    if (savedBracket.modified !== false) {
      try {
        const leagueSync = await syncLinkedLeagueResult(
          tournamentSlug,
          result,
          findMatch(savedBracket, result.matchId),
          options,
        );
        return { bracket: savedBracket, duplicate: false, leagueSync };
      } catch (error) {
        // The bracket completion is durable now. Returning a retryable error
        // makes the game's outbox redeliver the same completion; the duplicate
        // branch above performs the pending league write idempotently.
        return { error: linkedLeagueError(error) };
      }
    }
  }

  return { error: json(409, { error: 'The bracket changed while saving this result. Try reporting it again.' }) };
}

async function requireAdmin(event) {
  const adminCheck = await requireTournamentAdmin(event);

  if (adminCheck.error) {
    return { error: json(adminCheck.error.statusCode, { error: adminCheck.error.message }) };
  }

  return adminCheck;
}

async function requireMatchReporter(event) {
  const adminToken = getAdminToken();
  const matchResultToken = getMatchResultToken();
  const bearerToken = getBearerToken(event);

  if ((matchResultToken && bearerToken === matchResultToken) || (adminToken && bearerToken === adminToken)) {
    return { ok: true, method: 'token' };
  }

  const adminCheck = await requireTournamentAdmin(event);

  if (adminCheck.ok) {
    return adminCheck;
  }

  if (!matchResultToken) {
    return { error: json(503, { error: 'Tournament match result token is not configured on Netlify.' }) };
  }

  return { error: json(401, { error: 'Enter the tournament match result token or sign in with a host-approved account.' }) };
}

function requireAuthoritativeGameReporter(event) {
  const matchResultToken = getMatchResultToken();
  const bearerToken = getBearerToken(event);

  if (!matchResultToken) {
    return { error: json(503, { error: 'Tournament match result token is not configured on Netlify.' }) };
  }

  if (bearerToken !== matchResultToken) {
    return { error: json(401, { error: 'This authoritative game result is not authorized.' }) };
  }

  return { ok: true, method: 'match-result-token' };
}

export async function handleTournamentBracketEvent(event) {
  if (event.httpMethod === 'OPTIONS') {
    return json(204, {});
  }

  const requestedMatchId = cleanText(event.queryStringParameters?.matchId);

  if (event.httpMethod === 'GET') {
    const tournamentSlug = getTournamentSlug(event);

    if (!tournamentSlug) {
      return json(400, { error: 'Choose a tournament before loading a bracket.' });
    }

    try {
      if (!await mayViewSlug(event, tournamentSlug)) return hiddenTournament();
      const bracket = await loadBracket(tournamentSlug);

      if (requestedMatchId) {
        const matchDetails = publicMatchDetails(bracket, requestedMatchId);

        if (!matchDetails) {
          return json(404, { error: 'That match was not found in this bracket.' });
        }

        return json(200, { ok: true, match: matchDetails });
      }

      return json(200, { ok: true, bracket: publicBracket(bracket) });
    } catch (error) {
      console.error('Public bracket load failed', error);
      return json(500, { error: 'Bracket storage is not available yet.' });
    }
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use GET to load a bracket or POST to manage one.' });
  }

  let payload;

  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Bracket payload must be valid JSON.' });
  }

  const tournamentSlug = getTournamentSlug(event, payload);

  if (!tournamentSlug) {
    return json(400, { error: 'Choose a tournament before loading a bracket.' });
  }

  try {
    if (tournamentSlug.startsWith('venue-r2-')) return json(409, { error: 'Venue events use manual competition entry.' });
    if (payload.action === 'generate') {
      const adminCheck = await requireAdmin(event);

      if (adminCheck.error) {
        return adminCheck.error;
      }

      return await guardResponse(tournamentSlug, json, async commit => {
        if (await isHostedTournamentDeleted(tournamentSlug)) {
          return json(410, {
            error: 'This tournament has been deleted and cannot generate a new bracket.',
            code: 'tournament_deleted',
          });
        }

        const tournament = await loadTournamentForBracket(tournamentSlug);
        if (tournament?.competitionMeta?.raw?.leagueFormatVersion === 'euchre-1v1-season-v1') {
          return json(409, { error: 'League game brackets are managed by the league.', code: 'league_managed_bracket' });
        }
        const checkInStatus = checkInOpenStatus(tournament);

        if (!checkInStatus.open && payload.allowEarly !== true) {
          return json(403, {
            error: checkInStatus.error,
            opensAt: checkInStatus.opensAt?.toISOString(),
          });
        }

        const signups = await loadTournamentSignups(tournamentSlug);

        if (signups.length < 2) {
          return json(400, { error: 'At least two signups are required before generating a bracket.' });
        }

        const tournamentMode = await loadTournamentMode(tournamentSlug);

        if (tournamentMode.value === 'four-player-double-elimination' && signups.length !== 4) {
          return json(400, {
            error: '4-Man Double Elimination requires exactly four registered players before generating a bracket.',
          });
        }

        if (tournamentMode.value === 'three-player-two-life' && signups.length !== 3) {
          return json(400, {
            error: '3-Man Two-Life requires exactly three registered players before generating a bracket.',
          });
        }

        if (!canGenerateTournamentMode(tournamentMode.value)) {
          return json(400, {
            error: `${tournamentMode.label} is saved for this event, but bracket generation for that mode is not wired yet.`,
          });
        }

        const bracket = tournamentMode.value === 'four-player-double-elimination'
          ? buildFourPlayerDoubleEliminationBracket({ tournamentSlug, signups, includeAdminFields: true, gameSlug: tournament?.gameSlug })
          : tournamentMode.value === 'three-player-two-life'
            ? buildThreePlayerTwoLifeBracket({ tournamentSlug, signups, includeAdminFields: true, gameSlug: tournament?.gameSlug })
            : buildBracket({ tournamentSlug, signups, includeAdminFields: true, gameSlug: tournament?.gameSlug });

        try {
          // League fixtures are intentionally one assigned head-to-head event in
          // this release. Tournament-placement points require a separately
          // approved and versioned scoring contract.
          await validateLinkedLeagueTournamentSetup({
            tournament,
            tournamentMatch: findMatch(bracket, `${tournamentSlug}-r1-m1`),
            entrantCount: signups.length,
          });
        } catch (error) {
          return linkedLeagueError(error);
        }
        const savedBracket = await commit(() => saveBracket(bracket));

        return json(201, { ok: true, bracket: savedBracket });
      });
    }

    if (payload.action === 'reset') {
      const adminCheck = await requireAdmin(event);

      if (adminCheck.error) {
        return adminCheck.error;
      }

      return await guardResponse(tournamentSlug, json, async commit => {
        const existing = await loadBracket(tournamentSlug);
        if (existing?.euchreLeagueAssignment) return json(409, { error: 'League game brackets cannot be reset manually.', code: 'league_managed_bracket' });

        await commit(() => deleteBracket(tournamentSlug));

        return json(200, { ok: true, bracket: null });
      });
    }

    if (payload.action === 'report-winner') {
      const reporterCheck = await requireMatchReporter(event);

      if (reporterCheck.error) {
        return reporterCheck.error;
      }

      const matchId = cleanText(payload.matchId);
      const winnerId = cleanText(payload.winnerId);
      const result = await reportWinnerWithRetry(tournamentSlug, matchId, winnerId);

      if (result.error) {
        return result.error;
      }

      return json(200, { ok: true, bracket: result.bracket });
    }

    if (payload.action === 'report-result') {
      const reporterCheck = requireAuthoritativeGameReporter(event);

      if (reporterCheck.error) {
        return reporterCheck.error;
      }

      let normalizedResult;

      try {
        normalizedResult = normalizeTournamentResultCallback(payload, tournamentSlug);
      } catch (error) {
        if (error instanceof TournamentGameContractError) {
          return json(error.statusCode, { error: error.message, code: error.code });
        }

        throw error;
      }

      const result = await reportAuthoritativeResultWithRetry(tournamentSlug, normalizedResult);

      if (result.error) {
        return result.error;
      }

      return json(200, {
        ok: true,
        protocolVersion: TOURNAMENT_GAME_PROTOCOL_VERSION,
        duplicate: result.duplicate,
        bracket: result.bracket,
      });
    }

    return json(400, { error: 'Choose a supported bracket action.' });
  } catch (error) {
    console.error('Bracket management failed', error);
    return json(500, { error: 'Bracket storage is not available yet.' });
  }
}

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handleTournamentBracketEvent);
}
