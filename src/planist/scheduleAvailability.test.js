import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getScheduleAvailabilitySegments,
  getScheduleEntryAvailability,
  isScheduleEntryOutsideAvailability,
} from './scheduleAvailability.js';

test('marks a schedule entry outside declared lecturer availability', () => {
  const availability = {
    Poniedzialek: {
      enabled: true,
      segments: [{ start: '09:00', end: '11:00' }],
    },
  };

  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
  }, availability), false);
  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Poniedziałek',
    time: '08:30 - 09:30',
  }, availability), true);
  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Wtorek',
    time: '09:30 - 10:30',
  }, availability), true);
});

test('does not mark entries when no availability segments are declared', () => {
  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
  }, { Poniedzialek: { enabled: false, segments: [] } }), false);
  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
  }, {}), false);
});

test('supports contiguous legacy availability slots', () => {
  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Poniedziałek',
    time: '09:00 - 09:30',
  }, {
    slots: {
      'Poniedzialek|09:00': true,
      'Poniedzialek|09:15': true,
    },
  }), false);
  assert.equal(isScheduleEntryOutsideAvailability({
    day: 'Poniedziałek',
    time: '09:00 - 09:30',
  }, {
    slots: {
      'Poniedzialek|09:00': true,
      'Poniedzialek|09:30': true,
    },
  }), true);
});

test('selects the current availability matching the entry semester, mode, and specialization', () => {
  const records = [
    {
      rok_akademicki: '2025/26',
      semestr_numer: '2',
      tryb_studiow: 'STAC',
      specjalnosc: 'CTS',
      approved: { Poniedzialek: { segments: [{ start: '08:00', end: '10:00' }] } },
    },
    {
      rok_akademicki: '2026/27',
      semestr_numer: 'ALL',
      tryb_studiow: 'STAC',
      specjalnosc: '',
      approved: { Poniedzialek: { segments: [{ start: '09:00', end: '11:00' }] } },
    },
    {
      rok_akademicki: '2026/27',
      semestr_numer: '2',
      tryb_studiow: 'STAC',
      specjalnosc: 'CTS',
      approved: { Poniedzialek: { segments: [{ start: '10:00', end: '12:00' }] } },
    },
  ];

  assert.deepEqual(getScheduleEntryAvailability(records, {
    semester: '2',
    studyMode: 'STAC',
    specialization: 'ASiSK',
  }, { academicYear: '2026/2027' }), records[2].approved);
});

test('uses the selected plan variant when empty filters have no semester or specialization', () => {
  const specificAvailability = {
    Poniedzialek: { segments: [{ start: '10:00', end: '12:00' }] },
  };
  const generalAvailability = {
    Poniedzialek: { segments: [{ start: '08:00', end: '09:00' }] },
  };

  assert.deepEqual(getScheduleEntryAvailability([
    {
      rok_akademicki: '2026/27',
      semestr_numer: 'ALL',
      tryb_studiow: 'STAC',
      specjalnosc: '',
      approved: generalAvailability,
    },
    {
      rok_akademicki: '2026/27',
      semestr_numer: '2',
      tryb_studiow: 'STAC',
      specjalnosc: 'CTS',
      approved: specificAvailability,
    },
  ], {
    semester: '2',
    studyMode: 'STAC',
    specialization: '',
  }, {
    planKey: '2|STAC|ASiSK',
    semester: '',
    studyMode: 'STAC',
    specialization: '',
    academicYear: '2026/2027',
  }), specificAvailability);
});

  test('prefers the lecturer proposed availability over approved availability', () => {
    const proposedAvailability = {
      Poniedzialek: { segments: [{ start: '12:00', end: '14:00' }] },
    };

    const availability = getScheduleEntryAvailability([
      {
        rok_akademicki: '2026/27',
        semestr_numer: '2',
        tryb_studiow: 'STAC',
        specjalnosc: '',
        approved: {
          Poniedzialek: { segments: [{ start: '08:00', end: '10:00' }] },
        },
        proposed: { availability: proposedAvailability },
      },
    ], {
      semester: '2',
      studyMode: 'STAC',
    }, { academicYear: '2026/2027' });

    assert.deepEqual(availability, proposedAvailability);
    assert.equal(isScheduleEntryOutsideAvailability({
      day: 'Poniedzialek',
      time: '12:30 - 13:30',
    }, availability), false);
    assert.equal(isScheduleEntryOutsideAvailability({
      day: 'Poniedzialek',
      time: '09:00 - 10:00',
    }, availability), true);
  });

test('exposes normalized availability hours for the block details', () => {
  assert.deepEqual(getScheduleAvailabilitySegments({
    monday: { segments: [{ start: '09:00', end: '11:00' }] },
    'Wtorek': { segments: [{ start: '12:00', end: '13:00' }] },
  }), [
    { day: 'monday', start: 540, end: 660 },
    { day: 'tuesday', start: 720, end: 780 },
  ]);
});
