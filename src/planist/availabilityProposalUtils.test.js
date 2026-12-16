import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatAvailabilityProposalDate,
  getAvailabilityProposalLecturerName,
  getAvailabilityProposalScope,
  summarizeAvailabilityProposal,
} from './availabilityProposalUtils.js';

test('availability proposal summaries include the lecturer, study scope, and available time ranges', () => {
  const proposal = {
    wykladowca_id: 17,
    tytul_naukowy: 'dr',
    imie: 'Anna',
    nazwisko: 'Nowak',
    rok_akademicki: '2026/2027',
    semestr_numer: 'ALL',
    tryb_studiow: 'NSTAC',
    specjalnosc: '',
    availability: {
      Poniedzialek: { enabled: true, segments: [{ start: '08:00', end: '10:15' }] },
      Wtorek: { enabled: false, segments: [{ start: '12:00', end: '13:00' }] },
    },
  };

  assert.equal(getAvailabilityProposalLecturerName(proposal), 'dr Anna Nowak');
  assert.equal(getAvailabilityProposalScope(proposal), '2026/2027 · Cały rok · Niestacjonarne');
  assert.equal(summarizeAvailabilityProposal(proposal.availability), 'Poniedziałek 08:00–10:15');
});

test('availability proposal summaries handle empty availability and unknown lecturer names', () => {
  assert.equal(
    getAvailabilityProposalLecturerName({ wykladowca_id: 51 }),
    'Prowadzący 51',
  );
  assert.equal(summarizeAvailabilityProposal({}), 'Nie wskazano dostępnych przedziałów');
  assert.equal(formatAvailabilityProposalDate(null), 'Data zgłoszenia niedostępna');
});
