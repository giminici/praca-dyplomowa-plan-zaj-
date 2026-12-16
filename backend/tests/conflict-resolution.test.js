const assert = require('node:assert/strict');
const test = require('node:test');
const {
  getOpenSlotSuggestions,
  isLecturerAvailableAt,
  inspectMoveResolution,
} = require('../common/conflict-resolution');

const candidate = {
  planId: 1,
  planEntryId: 10,
  courseId: 20,
  lecturerId: 7,
  semester: '2',
  studyMode: 'STAC',
  specialization: '',
  day: 'Poniedziałek',
  time: '09:00 - 10:00',
  roomId: 3,
  group: ['G1'],
};

const planEntries = [
  candidate,
  {
    planId: 1,
    planEntryId: 12,
    courseId: 23,
    lecturerId: 8,
    semester: '2',
    day: 'Poniedziałek',
    time: '10:00 - 11:00',
    roomId: 3,
    group: ['G2'],
  },
  {
    planId: 1,
    planEntryId: 11,
    courseId: 21,
    lecturerId: 8,
    semester: '2',
    day: 'Poniedziałek',
    time: '11:00 - 12:00',
    roomId: 3,
    group: ['G2'],
  },
  {
    planId: 2,
    planEntryId: 22,
    courseId: 32,
    lecturerId: 7,
    semester: '4',
    day: 'Poniedziałek',
    time: '12:00 - 13:00',
  },
  {
    planId: 2,
    planEntryId: 23,
    courseId: 33,
    lecturerId: 9,
    semester: '2',
    day: 'Poniedziałek',
    time: '14:00 - 15:00',
    roomId: 8,
    group: ['G1'],
  },
];

const availabilityRows = [{
  semestr_numer: '2',
  tryb_studiow: 'STAC',
  specjalnosc: '',
  is_proposed: true,
  availability: {
    Poniedziałek: { segments: [{ start: '10:00', end: '14:00' }] },
    Wtorek: { segments: [] },
  },
}];

test('declared lecturer availability is checked against the requested interval', () => {
  assert.equal(isLecturerAvailableAt(candidate, 'Poniedziałek', 12 * 60, 13 * 60, availabilityRows), true);
  assert.equal(isLecturerAvailableAt(candidate, 'Poniedziałek', 9 * 60, 10 * 60, availabilityRows), false);
  assert.equal(isLecturerAvailableAt(candidate, 'Wtorek', 9 * 60, 10 * 60, []), true);
});

test('open-slot proposals avoid local and cross-plan lecturer conflicts and respect submitted hours', () => {
  const suggestions = getOpenSlotSuggestions(candidate, planEntries, availabilityRows, { limit: 3 });

  assert.deepEqual(suggestions[0], {
    day: 'Poniedziałek',
    startTime: '13:00',
    endTime: '14:00',
  });
  assert.equal(suggestions.some((suggestion) => suggestion.day === 'Wtorek'), false);
});

test('highlights every free slot even outside submitted lecturer availability', () => {
  const suggestions = getOpenSlotSuggestions(candidate, planEntries, availabilityRows, {
    limit: 500,
    ignoreLecturerAvailability: true,
  });

  assert.ok(suggestions.length > 8);
  assert.ok(suggestions.some((suggestion) => (
    suggestion.day === 'Wtorek' && suggestion.startTime === '07:00'
  )));
});

test('applying a proposal rechecks availability and cross-plan conflicts', () => {
  assert.equal(inspectMoveResolution(candidate, planEntries, availabilityRows, {
    day: 'Poniedziałek',
    startTime: '13:00',
    endTime: '14:00',
  }).allowed, true);

  assert.equal(inspectMoveResolution(candidate, planEntries, availabilityRows, {
    day: 'Poniedziałek',
    startTime: '12:00',
    endTime: '13:00',
  }).allowed, false);

  assert.equal(inspectMoveResolution(candidate, planEntries, availabilityRows, {
    day: 'Wtorek',
    startTime: '09:00',
    endTime: '10:00',
  }).allowed, false);
  assert.equal(inspectMoveResolution(candidate, planEntries, availabilityRows, {
    day: 'Wtorek',
    startTime: '09:00',
    endTime: '10:00',
  }, { ignoreLecturerAvailability: true }).allowed, true);

  const groupConflict = inspectMoveResolution(candidate, planEntries, availabilityRows, {
    day: 'Poniedziałek',
    startTime: '14:00',
    endTime: '15:00',
  });
  assert.equal(groupConflict.allowed, false);
  assert.deepEqual(groupConflict.conflicts[0].resources, ['grupa']);
});

test('open slots and applied moves reject room conflicts with other plans', () => {
  const crossPlanRoomEntry = {
    planId: 2,
    planEntryId: 24,
    courseId: 34,
    lecturerId: 9,
    semester: '4',
    day: 'Wtorek',
    time: '07:00 - 08:00',
    roomId: candidate.roomId,
    group: ['G2'],
  };
  const entries = [...planEntries, crossPlanRoomEntry];

  const suggestions = getOpenSlotSuggestions(candidate, entries, [], {
    startHour: 7,
    endHour: 8,
    limit: 500,
    ignoreLecturerAvailability: true,
  });
  assert.equal(suggestions.some((suggestion) => (
    suggestion.day === 'Wtorek' && suggestion.startTime === '07:00'
  )), false);

  const move = inspectMoveResolution(candidate, entries, [], {
    day: 'Wtorek',
    startTime: '07:00',
    endTime: '08:00',
  }, { ignoreLecturerAvailability: true });
  assert.equal(move.allowed, false);
  assert.deepEqual(move.conflicts[0].resources, ['sala']);
});
