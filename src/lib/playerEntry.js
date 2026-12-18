import { getTournamentPlayerOutcome } from './tournamentPlayerFlow.js';

// An invite is a way to open an event, never a way to grant a seat.
// Only follow public Hub routes. Don't pass through fragments, game tickets or auth codes.
export function eventFromInvite(value) {
  const input = value.trim();
  const matched = /^(?:(?:https:\/\/)?(?:www\.)?1v1tournaments\.org)?\/(?:check-in|tournaments)\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i.exec(input);
  if (matched) return '/tournaments/' + matched[1];
  return null;
}

export function searchSchedule(events, query) {
  const words = query.toLowerCase().trim().split(/\s+/);
  return events.filter(event => {
    const text = [event.title, event.gameName, event.location, event.slug].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
}

// The advertised bracket size can flex. Eligibility and any hard limit come from the host and signup API.
export function entryState({ status, registration, bracket, complete, receipt, roster = [] }) {
  const { account, signup, currentMatch, nextStep } = status;
  if (account?.hostApproved) return 'host';
  const outcome = getTournamentPlayerOutcome(status, complete);
  if (outcome) return outcome.nextStep;
  if (complete || bracket?.status === 'complete') return 'complete';
  if (account && signup && currentMatch?.id && nextStep === 'ready-match') return 'match';
  const onRoster = account?.id && roster.some(row => row.currentPlayer && row.accountId === account.id);
  if (account && (signup || onRoster || (account.id && receipt?.owner === account.id))) {
    if (nextStep === 'wait-opponent') return 'opponent';
    return 'joined';
  }
  if (bracket || registration.value !== 'open') return 'closed';
  if (!account) return 'signin';
  if (account.usernameRequired || !account.playerHandle) return 'username';
  if (account.emailVerified === false) return 'verify';
  return 'join';
}
