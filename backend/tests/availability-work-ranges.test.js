const assert = require('assert');
const {
  buildLecturerAvailabilityMap,
  getBestLecturerAvailability,
  solveSchedule,
  solveScheduleWithFallback,
} = require('../common/scheduler');

const makeDaySlots = (days) => Object.fromEntries(days.map((day) => [
  day,
  Array.from({ length: 32 }, (_, index) => 8 * 60 + index * 15),
]));

const availabilityByLecturerId = buildLecturerAvailabilityMap([
  {
    wykladowca_id: 7,
    semestr_numer: 'ALL',
    tryb_studiow: 'STAC',
    specjalnosc: '',
    availability: {
      Poniedzialek: {
        enabled: true,
        segments: [{ start: '10:00', end: '11:00' }],
      },
      Wtorek: {
        enabled: false,
        segments: [{ start: '08:00', end: '16:00' }],
      },
      Sroda: {
        segments: [{ start: '09:00', end: '10:00' }],
      },
    },
  },
]);

const annualEntry = availabilityByLecturerId[7]['ALL|STAC|'];
assert.deepEqual(
  annualEntry.segmentRanges.Poniedzialek,
  [{ start: 10 * 60, end: 11 * 60 }],
  'Włączony dzień powinien zachować swój przedział dostępności'
);
assert.equal(
  annualEntry.segmentRanges.Wtorek,
  undefined,
  'Wyłączony dzień nie powinien być traktowany jako dostępny'
);
assert.equal(
  annualEntry.slots['Wtorek|480'],
  undefined,
  'Wyłączony dzień nie powinien generować slotów dostępności'
);
assert.deepEqual(
  annualEntry.segmentRanges.Sroda,
  [{ start: 9 * 60, end: 10 * 60 }],
  'Starsze rekordy bez pola enabled powinny nadal być respektowane'
);

const item = {
  id: 701,
  subjectId: 71,
  name: 'Zajęcia testowe',
  lecturerId: 7,
  lecturer: 'Prowadzący',
  duration: 60,
  type: 'Wykład',
  group: 'A',
  semestr: '3',
  tryb: 'STAC',
  specjalnosc: '',
  students: new Set(),
};

const assertWithinWorkRange = async (algorithm) => {
  const result = await solveScheduleWithFallback(
    algorithm,
    [item],
    ['Poniedzialek', 'Wtorek'],
    makeDaySlots(['Poniedzialek', 'Wtorek']),
    { studyMode: 'STAC', maxTimeSeconds: 2 },
    availabilityByLecturerId,
    [101],
    { 101: 'Sala' },
    16 * 60
  );

  assert.equal(result.plan.length, 1, `${algorithm}: zajęcia powinny zostać zaplanowane w zgłoszonym przedziale`);
  assert.equal(result.plan[0].day, 'Poniedzialek', `${algorithm}: wyłączony wtorek nie powinien zostać użyty`);
  assert.equal(result.plan[0].start, 10 * 60, `${algorithm}: zajęcia powinny zaczynać się w zgłoszonym przedziale`);
};

const assertDisabledDayIsNotFallback = async (algorithm) => {
  const longItem = { ...item, id: 702, duration: 120 };
  const solve = algorithm === 'heuristic'
    ? Promise.resolve(solveSchedule(
      [longItem],
      ['Poniedzialek', 'Wtorek'],
      makeDaySlots(['Poniedzialek', 'Wtorek']),
      { studyMode: 'STAC' },
      availabilityByLecturerId,
      [101],
      { 101: 'Sala' },
      16 * 60
    ))
    : solveScheduleWithFallback(
      'cp-sat',
      [longItem],
      ['Poniedzialek', 'Wtorek'],
      makeDaySlots(['Poniedzialek', 'Wtorek']),
      { studyMode: 'STAC', maxTimeSeconds: 2 },
      availabilityByLecturerId,
      [101],
      { 101: 'Sala' },
      16 * 60
    );
  const result = await solve;

  assert.equal(result.plan.length, 0, `${algorithm}: zbyt długie zajęcia nie mieszczą się w dostępnych przedziałach`);
  assert.equal(result.unscheduled.length, 1, `${algorithm}: zajęcia powinny zostać oznaczone jako niezaplanowane`);
};

const assertAnnualSpecializedAvailability = () => {
  const annualSpecialized = { source: 'annual-specialized' };
  assert.strictEqual(
    getBestLecturerAvailability(
      9,
      { semestr: '5', tryb: 'STAC', specjalnosc: 'INF' },
      {
        9: {
          '5|STAC|INF': { source: 'semester-specific' },
          'ALL|STAC|INF': annualSpecialized,
        },
      }
    ),
    annualSpecialized,
    'Roczny wpis pasujący do specjalizacji powinien mieć zastosowanie także bez wpisu ogólnego'
  );
};

const run = async () => {
  assertAnnualSpecializedAvailability();
  await assertWithinWorkRange('heuristic');
  await assertWithinWorkRange('cp-sat');
  await assertDisabledDayIsNotFallback('heuristic');
  await assertDisabledDayIsNotFallback('cp-sat');
  console.log('availability work ranges test passed');
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
