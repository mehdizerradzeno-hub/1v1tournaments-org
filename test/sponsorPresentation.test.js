import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONFIRMED_SPONSORS,
  EVENT_SPONSORSHIP_TIERS,
  getConfirmedSponsors,
  prepareSponsorInquiry,
  sponsorMailto,
} from '../src/lib/sponsorPresentation.js';
import { validateSponsorInquiry } from '../src/lib/sponsorEngine/index.js';

test('public sponsor registry starts empty instead of exposing prospects by default', () => {
  assert.deepEqual(CONFIRMED_SPONSORS, []);
  assert.deepEqual(getConfirmedSponsors(), []);
});

test('sponsor inquiry mailto targets the approved inbox', () => {
  assert.equal(
    sponsorMailto('TEN20 sponsorship'),
    'mailto:mehdi.zerrad@1v1spades.com?subject=TEN20%20sponsorship',
  );
});

test('tiered sponsorship inventory is explicit and does not create sponsor records', () => {
  assert.deepEqual(EVENT_SPONSORSHIP_TIERS.map((tier) => tier.price), ['$50', '$100', '$250']);
  assert.equal(EVENT_SPONSORSHIP_TIERS.find((tier) => tier.recommended)?.id, 'supporting');
  assert.deepEqual(CONFIRMED_SPONSORS, []);
});

function validInquiry(message) {
  return {
    name: 'Founder',
    company: 'Example Business',
    workEmail: 'founder@example.com',
    sponsorshipInterest: 'Tournament sponsorship',
    consent: true,
    message,
  };
}

test('blank optional message gets the same fallback used by eligibility and submission', () => {
  const prepared = prepareSponsorInquiry(validInquiry(''), { eventName: 'TEN20 event', tierName: 'Supporting Sponsor' });
  const validation = validateSponsorInquiry(prepared.validationInput);

  assert.equal(validation.accepted, true);
  assert.match(prepared.validationInput.message, /TEN20 event/);
  assert.equal(prepared.submissionInput.message, '[Supporting Sponsor · TEN20 event] I’d like to discuss sponsorship opportunities for TEN20 event.');
});

test('short message remains blocked by the shared validation path', () => {
  const prepared = prepareSponsorInquiry(validInquiry('Too short'), { eventName: 'TEN20 event', tierName: 'Community Sponsor' });
  const validation = validateSponsorInquiry(prepared.validationInput);

  assert.equal(validation.accepted, false);
  assert.match(validation.errors.join(' '), /at least 10 characters/);
});

test('normal message remains eligible and carries tier and event context to submission', () => {
  const prepared = prepareSponsorInquiry(validInquiry('We would like to support the next event.'), { eventName: 'TEN20 event', tierName: 'Presenting Sponsor' });
  const validation = validateSponsorInquiry(prepared.validationInput);

  assert.equal(validation.accepted, true);
  assert.match(prepared.submissionInput.message, /^\[Presenting Sponsor · TEN20 event\]/);
  assert.equal(prepared.submissionInput.sourcePage, '/sponsors');
});
