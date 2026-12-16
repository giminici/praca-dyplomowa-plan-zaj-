const assert = require('node:assert/strict');
const test = require('node:test');
const {
  isValidDateOnly,
  isValidTime,
  parsePositiveInteger,
  normalizeAvailabilitySpecialization,
  getAvailabilityScopeValidationError,
  hasAvailabilityUpdateFields,
} = require('../common/api-contracts');

test('wspólne kontrakty walidują daty, godziny i identyfikatory', () => {
  assert.equal(isValidDateOnly('2026-10-01'), true);
  assert.equal(isValidDateOnly('2026-02-30'), false);
  assert.equal(isValidDateOnly('01-10-2026'), false);
  assert.equal(isValidTime('08:30'), true);
  assert.equal(isValidTime('24:00'), false);
  assert.equal(parsePositiveInteger('12'), 12);
  assert.equal(parsePositiveInteger('0'), null);
  assert.equal(parsePositiveInteger('1.5'), null);
});

test('wspólne kontrakty walidują zakres i aktualizacje dostępności', () => {
  assert.equal(getAvailabilityScopeValidationError({
    rok_akademicki: '2026/2027',
    semestr_numer: '1',
    tryb_studiow: 'STAC',
  }), null);
  assert.match(getAvailabilityScopeValidationError({ semestr_numer: '1' }), /wymagane/i);
  assert.equal(normalizeAvailabilitySpecialization('  INF  '), 'INF');
  assert.equal(normalizeAvailabilitySpecialization(null), '');
  assert.equal(hasAvailabilityUpdateFields({
    wykladowca_id: 1,
    slot_id: false,
    czy_dostepny: false,
  }), true);
  assert.equal(hasAvailabilityUpdateFields({ wykladowca_id: 1, slot_id: 2 }), false);
});
