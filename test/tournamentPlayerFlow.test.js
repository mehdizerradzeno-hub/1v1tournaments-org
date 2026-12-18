import test from 'node:test';
import assert from 'node:assert/strict';

import { buildBracket, setMatchWinner } from '../netlify/functions/tournament-bracket.mjs';
import { findPlayerMatchStatus } from '../netlify/functions/tournament-player-status.mjs';
import { getTournamentPlayerAction, getTournamentPlayerOutcome, getTournamentPlayerSteps } from '../src/lib/tournamentPlayerFlow.js';

const paths = {
  checkInPath: '/check-in/friday-cup',
  matchStatusPath: '/tournaments/friday-cup#my-match',
  tournamentPath: '/tournaments/friday-cup',
};

for (const gameSlug of ['spades', 'euchre']) {
  test(`${gameSlug} finalists see results or champion copy even with a saved signup`, () => {
    const signups = ['Alex', 'Blake'].map((playerName, i) => ({
      id: `signup-${i}`,
      accountId: `account-${i}`,
      playerName,
      createdAt: new Date(i).toISOString(),
    }));
    const bracket = buildBracket({ tournamentSlug: 'friday-cup', gameSlug, signups });
    const match = bracket.rounds[0].matches[0];
    setMatchWinner(bracket, match, match.players[0]);
    const status = (signup) => ({
      signup,
      bracketStatus: bracket.status,
      ...findPlayerMatchStatus(bracket, signup),
    });

    const loser = status(signups[1]);
    assert.equal(loser.nextStep, 'eliminated');
    const outcome = getTournamentPlayerOutcome(loser, false);
    assert.equal(outcome.nextStep, 'complete');
    assert.match(outcome.body, /final bracket/);
    assert.doesNotMatch(outcome.body, /seed|roster|publish match links/i);
    assert.match(getTournamentPlayerOutcome(status(signups[0]), true).title, /champion/);
  });
}

test('a completed bracket takes precedence while player status catches up', () => {
  const signup = { playerName: 'Alex' };
  const outcome = getTournamentPlayerOutcome({ signup, nextStep: 'wait-bracket' }, true);
  assert.equal(outcome.nextStep, 'complete');
  assert.match(outcome.title, /results/i);
});

test('elimination during live play points to remaining matches without announcing a final', () => {
  const outcome = getTournamentPlayerOutcome({ nextStep: 'eliminated', bracketStatus: 'published' }, false);
  assert.equal(outcome.nextStep, 'eliminated');
  assert.match(outcome.body, /remaining matches/);
});

test('active and pre-seeding players keep their regular instructions', () => {
  const signup = { playerName: 'Alex' };
  for (const nextStep of ['wait-bracket', 'wait-opponent', 'ready-match']) {
    assert.equal(getTournamentPlayerOutcome({ signup, nextStep }, false), null);
  }
});

test('player flow starts with one account action when no account is present', () => {
  const action = getTournamentPlayerAction({ ...paths, isBracketLive: false, registrationOpen: true });
  const steps = getTournamentPlayerSteps({});

  assert.deepEqual(action, { label: 'Create or sign in', href: paths.checkInPath, state: 'account' });
  assert.equal(steps.length, 3);
  assert.equal(steps[0].current, true);
  assert.equal(steps[1].title, 'Join');
  assert.equal(steps[2].title, 'Open match');
});

test('a signed-in player advances to joining before match access', () => {
  const account = { playerName: 'Jordan' };
  const action = getTournamentPlayerAction({ ...paths, account, isBracketLive: false, registrationOpen: true });
  const steps = getTournamentPlayerSteps({ account });

  assert.equal(action.label, 'Join Tournament');
  assert.equal(steps[0].complete, true);
  assert.equal(steps[1].current, true);
  assert.equal(steps[2].complete, false);
});

test('only a signed-up player with an assigned match receives the match-opening state', () => {
  const account = { playerName: 'Jordan' };
  const signup = { playerName: 'Jordan' };
  const currentMatch = { id: 'friday-cup-r1-m1' };
  const action = getTournamentPlayerAction({
    ...paths,
    account,
    currentMatch,
    isBracketLive: true,
    registrationOpen: false,
    signup,
  });
  const steps = getTournamentPlayerSteps({ account, currentMatch, signup });

  assert.equal(action.label, 'Open My Match');
  assert.equal(action.href, paths.matchStatusPath);
  assert.deepEqual(steps.map((step) => step.complete), [true, true, true]);
});
