const assert = require('assert');
const {
  calculateFallbackObjectiveBreakdown,
  calculateFallbackObjectiveValue,
  ensureObjectiveBreakdown,
  solveSchedule,
  solveScheduleWithFallback,
} = require('../common/scheduler');

const duplicateNameUnscheduled = solveSchedule(
  [
    { id: 'physics-1', name: 'Fizyka', type: 'Laboratorium', lecturerId: 51, lecturer: 'Prowadzący', duration: 90, group: ['1'] },
    { id: 'physics-2', name: 'Fizyka', type: 'Laboratorium', lecturerId: 51, lecturer: 'Prowadzący', duration: 90, group: ['2'] },
  ],
  ['Poniedzialek'],
  { Poniedzialek: [480] },
  {},
  {},
  [],
  {},
  480
);
assert.deepEqual(
  duplicateNameUnscheduled.unscheduled.map((item) => item.id).sort(),
  ['physics-1', 'physics-2'],
  'Niezaplanowane grupy tego samego przedmiotu muszą pozostać osobnymi pozycjami',
);

const items = [
  {
    id: 801,
    subjectId: 1,
    name: 'Zajęcia 1',
    lecturerId: 81,
    lecturer: 'Wykładowca 1',
    duration: 60,
    type: 'Ćwiczenia',
    group: ['G1'],
    students: new Set(),
  },
  {
    id: 802,
    subjectId: 2,
    name: 'Zajęcia 2',
    lecturerId: 82,
    lecturer: 'Wykładowca 2',
    duration: 60,
    type: 'Ćwiczenia',
    group: ['G2'],
    students: new Set(),
  },
];

solveScheduleWithFallback(
  'cp-sat',
  items,
  ['Poniedzialek'],
  { Poniedzialek: [480] },
  {},
  {},
  [101],
  { 101: 'Sala testowa' },
  600
).then(async (result) => {
  assert.equal(result.plan.length, 1, 'Heurystyka powinna zaplanować zajęcia, gdy CP-SAT odrzucił cały plan');
  assert.equal(result.unscheduled.length, 1, 'Zajęcia, których nie można umieścić bez konfliktu, powinny pozostać niezaplanowane');
  assert.notEqual(result.optimization.status, 'FALLBACK', 'CP-SAT powinien sam znaleźć najlepszy częściowy plan');
  assert(Number.isFinite(result.optimization.objectiveValue), 'CP-SAT powinien zwrócić wartość funkcji celu');
  assert.equal(result.optimization.seededBy, 'heuristic', 'Heurystyka powinna podpowiedzieć rozwiązanie startowe solverowi CP-SAT');
  assert(result.optimization.heuristicSeedAssignments > 0, 'Podpowiedź heurystyczna powinna zawierać zaplanowane zajęcia');

  const sameLecturerResult = await solveScheduleWithFallback(
    'cp-sat',
    [
      { ...items[0], id: 811, lecturerId: 91, group: ['G1'] },
      { ...items[1], id: 812, lecturerId: 91, group: ['G2'] },
    ],
    ['Poniedzialek'],
    { Poniedzialek: [480, 540] },
    {},
    {
      91: {
        'ALL|STAC|': {
          explicit: true,
          slots: Object.fromEntries(
            [480, 495, 510, 525, 540, 555, 570, 585]
              .map((start) => [`Poniedzialek|${start}`, true])
          ),
        },
      },
    },
    [101],
    { 101: 'Sala testowa' },
    600
  );
  assert.equal(sameLecturerResult.plan.length, 2, 'Oba zajęcia tego samego wykładowcy powinny być zaplanowane');
  assert.equal(
    sameLecturerResult.optimization.objectiveValue,
    -150000,
    'CP-SAT powinien naliczyć bonus za sąsiadujące zajęcia tego samego wykładowcy'
  );
  assert.equal(
    sameLecturerResult.optimization.objectiveBreakdown.total,
    sameLecturerResult.optimization.objectiveValue,
    'Suma rozbicia funkcji celu powinna zgadzać się z wynikiem CP-SAT'
  );
  assert.equal(sameLecturerResult.optimization.solverObjectiveValue, -150000);
  assert.equal(sameLecturerResult.optimization.solverObjectiveSource, 'cp-sat');
  assert.equal(sameLecturerResult.optimization.objectiveBreakdown.adjacencyBonus, -150000);

  const disjointPeriodResult = await solveScheduleWithFallback(
    'cp-sat',
    [
      {
        ...items[0],
        id: 815,
        lecturerId: 96,
        duration: 15,
        group: ['G1'],
        data_rozpoczecia: '2026-10-01',
        data_zakonczenia: '2026-10-31',
      },
      {
        ...items[1],
        id: 816,
        lecturerId: 96,
        duration: 15,
        group: ['G1'],
        data_rozpoczecia: '2026-11-01',
        data_zakonczenia: '2026-11-30',
      },
    ],
    ['Poniedzialek'],
    { Poniedzialek: [480] },
    { studyMode: 'STAC', maxTimeSeconds: 2 },
    {},
    [101],
    { 101: 'Sala testowa' },
    495
  );
  assert.equal(
    disjointPeriodResult.plan.length,
    2,
    'Zajęcia w rozłącznych okresach powinny zostać zaplanowane w tym samym slocie',
  );
  assert.equal(disjointPeriodResult.optimization.seededBy, 'heuristic');
  assert.equal(disjointPeriodResult.optimization.heuristicSeedAssignments, 2);

  const cancelledPreferenceResult = await solveScheduleWithFallback(
    'cp-sat',
    [{ ...items[0], id: 813, lecturerId: 94 }],
    ['Poniedzialek'],
    { Poniedzialek: [480, 540] },
    {
      lecturerPreferences: { 94: { 42: -30, 43: -10 } },
      preferredLecturerDays: ['Wtorek'],
      latePreference: 0,
      timeAndDayToSlotId: { Poniedzialek: { 480: 42, 540: 43 } },
    },
    {},
    [101, 102],
    { 101: 'Sala testowa', 102: 'Druga sala' },
    600
  );
  assert.equal(cancelledPreferenceResult.plan.length, 1, 'Zajęcia powinny być zaplanowane mimo znoszących się preferencji');
  assert.equal(cancelledPreferenceResult.optimization.objectiveBreakdown.lecturerPreferencePenalty, -30);
  assert.equal(cancelledPreferenceResult.optimization.objectiveBreakdown.preferredDayPenalty, 30);
  assert.equal(cancelledPreferenceResult.optimization.objectiveValue, 0);
  assert.equal(
    cancelledPreferenceResult.optimization.unscheduledPenaltyPerLesson,
    61,
    'Kara za niezaplanowanie powinna uwzględniać wartości bezwzględne kryteriów, nawet gdy ich suma dla slotu wynosi zero'
  );

  const softCriteriaResult = await solveScheduleWithFallback(
    'cp-sat',
    [{ ...items[0], id: 814, lecturerId: 95, preferredStart: 540 }],
    ['Poniedzialek'],
    { Poniedzialek: [480] },
    {
      lecturerPreferences: { 95: { 42: 7 } },
      preferredLecturerDays: ['Wtorek'],
      latePreference: 0,
      timeAndDayToSlotId: { Poniedzialek: { 480: 42 } },
    },
    {},
    [101],
    { 101: 'Sala testowa' },
    495
  );
  assert.equal(softCriteriaResult.optimization.objectiveBreakdown.lecturerPreferencePenalty, 7);
  assert.equal(softCriteriaResult.optimization.objectiveBreakdown.preferredStartPenalty, 7200);
  assert.equal(softCriteriaResult.optimization.objectiveBreakdown.preferredDayPenalty, 30);
  assert.equal(softCriteriaResult.optimization.objectiveBreakdown.total, 7237);
  console.log('scheduler partial-plan optimization test passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

const groupedItems = [
  { id: 901, subjectId: 9, name: 'Ćwiczenia A', type: 'Ćwiczenia', duration: 60, semestr: '1', tryb: 'STAC', specjalnosc: 'INF', tydzien_od: 1, tydzien_do: 1 },
  { id: 902, subjectId: 9, name: 'Ćwiczenia B', type: 'Ćwiczenia', duration: 60, semestr: '1', tryb: 'STAC', specjalnosc: 'INF', tydzien_od: 2, tydzien_do: 2 },
];
const negativeObjective = calculateFallbackObjectiveValue(
  [
    { courseId: 901, day: 'Poniedzialek', start: 480, roomId: 101 },
    { courseId: 902, day: 'Poniedzialek', start: 480, roomId: 101 },
  ],
  groupedItems,
  ['Poniedzialek'],
  { Poniedzialek: [480] },
  {},
  {},
  600,
  1
);
assert.equal(negativeObjective, -150000, 'Wartość funkcji celu powinna uwzględniać ujemny bonus za grupowanie');

const fallbackObjectiveWithUnscheduledLesson = calculateFallbackObjectiveValue(
  [{ courseId: 901, day: 'Poniedzialek', start: 480, roomId: 101 }],
  groupedItems,
  ['Poniedzialek'],
  { Poniedzialek: [480] },
  {},
  {},
  600,
  250001
);
assert.equal(
  fallbackObjectiveWithUnscheduledLesson,
  250001,
  'Ocena planu awaryjnego powinna doliczyć karę za każde niezaplanowane zajęcia'
);

const fallbackBreakdown = calculateFallbackObjectiveBreakdown(
  [{ courseId: 921, day: 'Poniedzialek', start: 540, roomId: 101 }],
  [{
    id: 921,
    lecturerId: 92,
    duration: 60,
    preferredStart: 480,
  }],
  ['Poniedzialek'],
  { Poniedzialek: [480, 540] },
  {
    lecturerPreferences: { 92: { 42: 7 } },
    preferredLecturerDays: ['Wtorek'],
    latePreference: 50,
    timeAndDayToSlotId: { Poniedzialek: { 540: 42 } },
  },
  {},
  600,
  100
);
assert.deepEqual(fallbackBreakdown, {
  lecturerPreferencePenalty: 7,
  preferredStartPenalty: 7200,
  preferredDayPenalty: 30,
  lateHourPenalty: 50,
  windowGapPenalty: 0,
  spreadPenalty: 0,
  groupingBonus: 0,
  adjacencyBonus: 0,
  unscheduledPenalty: 0,
  total: 7287,
}, 'Rozbicie fallbacku powinno podawać składniki i sumę funkcji celu');

const independentlyCountedBreakdown = calculateFallbackObjectiveBreakdown(
  [{ courseId: 922, day: 'Poniedzialek', start: 480, roomId: 101 }],
  [{ id: 922, lecturerId: 93, duration: 60, preferredStart: 480 }],
  ['Poniedzialek'],
  { Poniedzialek: [480] },
  {
    lecturerPreferences: { 93: { 1: -100 } },
    preferredLecturerDays: ['Wtorek'],
    latePreference: 50,
  },
  {},
  600,
  100
);
assert.deepEqual(independentlyCountedBreakdown, {
  lecturerPreferencePenalty: -100,
  preferredStartPenalty: 0,
  preferredDayPenalty: 30,
  lateHourPenalty: 0,
  windowGapPenalty: 0,
  spreadPenalty: 0,
  groupingBonus: 0,
  adjacencyBonus: 0,
  unscheduledPenalty: 0,
  total: -70,
}, 'Rozbicie fallbacku powinno liczyć każde kryterium niezależnie, także gdy składniki się znoszą');

const reconstructedBreakdown = ensureObjectiveBreakdown(
  { objectiveValue: fallbackBreakdown.total, unscheduledPenaltyPerLesson: 100 },
  [{ courseId: 921, day: 'Poniedzialek', start: 540, roomId: 101 }],
  [{ id: 921, lecturerId: 92, duration: 60, preferredStart: 480 }],
  ['Poniedzialek'],
  { Poniedzialek: [480, 540] },
  {
    lecturerPreferences: { 92: { 42: 7 } },
    preferredLecturerDays: ['Wtorek'],
    latePreference: 50,
    timeAndDayToSlotId: { Poniedzialek: { 540: 42 } },
  },
  {},
  600,
  100
);
assert.deepEqual(
  reconstructedBreakdown,
  fallbackBreakdown,
  'Brak rozbicia w raporcie CP-SAT powinien być uzupełniony z planu, gdy suma jest zgodna z oceną'
);
assert.throws(
  () => ensureObjectiveBreakdown(
    { objectiveValue: fallbackBreakdown.total + 1, unscheduledPenaltyPerLesson: 100 },
    [{ courseId: 921, day: 'Poniedzialek', start: 540, roomId: 101 }],
    [{ id: 921, lecturerId: 92, duration: 60, preferredStart: 480 }],
    ['Poniedzialek'],
    { Poniedzialek: [480, 540] },
    {
      lecturerPreferences: { 92: { 2: 7 } },
      preferredLecturerDays: ['Wtorek'],
      latePreference: 50,
    },
    {},
    600,
    100
  ),
  (error) => error.code === 'OBJECTIVE_BREAKDOWN_MISMATCH',
  'Niezgodność rozbicia z oceną CP-SAT powinna zgłosić jawny błąd'
);

const sameLecturerFallbackObjective = calculateFallbackObjectiveValue(
  [
    { courseId: 911, day: 'Poniedzialek', start: 480, roomId: 101 },
    { courseId: 912, day: 'Poniedzialek', start: 540, roomId: 101 },
  ],
  [
    { id: 911, lecturerId: 99, duration: 60 },
    { id: 912, lecturerId: 99, duration: 60 },
  ],
  ['Poniedzialek'],
  { Poniedzialek: [480, 540] },
  {},
  {
    99: {
      'ALL|STAC|': { slots: { 'Poniedzialek|480': true } },
    },
  },
  600,
  1
);
assert.equal(
  sameLecturerFallbackObjective,
  -150000,
  'Ocena heurystyczna powinna naliczyć bonus za sąsiednie zajęcia tego samego wykładowcy'
);
