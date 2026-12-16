const assert = require('assert');
const { getPracticalGroupingPairs, solveSchedule } = require('../common/scheduler');

const run = async () => {
  const { buildAndSolve } = await import('../routes/src/solver.js');
  const practicalClasses = [
    {
      id: 1, subjectId: 25, type: 'Laboratorium', duration: 90,
      semestr: '3', tryb: 'STAC', specjalnosc: '',
      tydzien_od: 1, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie',
    },
    {
      id: 2, subjectId: 25, type: 'Laboratorium', duration: 90,
      semestr: '3', tryb: 'STAC', specjalnosc: '',
      tydzien_od: 2, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie',
    },
    {
      id: 3, subjectId: 25, type: 'Laboratorium', duration: 90,
      semestr: '3', tryb: 'STAC', specjalnosc: '',
      tydzien_od: 3, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie',
    },
    {
      id: 4, subjectId: 25, type: 'Wykład', duration: 90,
      semestr: '3', tryb: 'STAC', specjalnosc: '',
      tydzien_od: 2, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie',
    },
  ];
  assert.deepEqual(
    getPracticalGroupingPairs(practicalClasses),
    [{ firstId: 1, secondId: 2 }, { firstId: 2, secondId: 3 }],
    'Tylko praktyczne zajęcia tego samego przedmiotu, odbywające się naprzemiennie, powinny być grupowane'
  );
  const matchingPeriods = practicalClasses.slice(0, 2).map((item) => ({
    ...item,
    data_rozpoczecia: '2026-10-01',
    data_zakonczenia: '2026-12-31',
  }));
  assert.deepEqual(
    getPracticalGroupingPairs(matchingPeriods),
    [{ firstId: 1, secondId: 2 }],
    'Naprzemienne zajęcia z identycznym okresem powinny być grupowane'
  );
  assert.deepEqual(
    getPracticalGroupingPairs([
      matchingPeriods[0],
      {
        ...matchingPeriods[1],
        data_rozpoczecia: '2026-11-01',
        tydzien_od: 2,
      },
    ]),
    [{ firstId: 1, secondId: 2 }],
    'Zajęcia z różnymi okresami powinny być grupowane, jeśli tygodnie wystąpień się nie pokrywają'
  );
  assert.deepEqual(
    getPracticalGroupingPairs([
      {
        ...practicalClasses[0],
        cykl_tygodniowy: 'co_tydzien',
        data_rozpoczecia: '2026-10-01',
        data_zakonczenia: '2026-10-31',
      },
      {
        ...practicalClasses[1],
        cykl_tygodniowy: 'co_tydzien',
        data_rozpoczecia: '2026-11-01',
        data_zakonczenia: '2026-12-15',
      },
    ]),
    [{ firstId: 1, secondId: 2 }],
    'Praktyczne zajęcia z rozłącznymi okresami powinny być grupowane również bez cyklu co dwa tygodnie'
  );
  assert.deepEqual(
    getPracticalGroupingPairs([
      {
        ...practicalClasses[0],
        cykl_tygodniowy: 'co_tydzien',
        data_rozpoczecia: '2026-10-01',
        data_zakonczenia: '2026-11-15',
      },
      {
        ...practicalClasses[1],
        cykl_tygodniowy: 'co_tydzien',
        data_rozpoczecia: '2026-11-01',
        data_zakonczenia: '2026-12-15',
      },
    ]),
    [],
    'Praktyczne zajęcia z pokrywającymi się okresami nie powinny współdzielić terminu'
  );
  const heuristicPlan = solveSchedule(
    practicalClasses.slice(0, 2).map((item) => ({
      ...item,
      name: 'Laboratorium',
      lecturerId: null,
      group: String(item.id),
      students: new Set(),
    })),
    ['Poniedzialek'],
    [480, 540],
    { studyMode: 'NSTAC' },
    {},
    [1],
    { 1: 'Sala 1' }
  );
  assert.equal(heuristicPlan.plan[0].start, heuristicPlan.plan[1].start);
  assert.equal(heuristicPlan.plan[0].roomId, heuristicPlan.plan[1].roomId);

  const periodPlan = solveSchedule(
    practicalClasses.slice(0, 2).map((item, index) => ({
      ...item,
      name: 'Laboratorium',
      lecturerId: null,
      group: String(item.id),
      students: new Set(),
      cykl_tygodniowy: 'co_tydzien',
      tydzien_od: null,
      tydzien_do: null,
      data_rozpoczecia: index === 0 ? '2026-10-01' : '2026-11-01',
      data_zakonczenia: index === 0 ? '2026-10-31' : '2026-12-15',
    })),
    ['Poniedzialek'],
    [480, 540],
    { studyMode: 'NSTAC' },
    {},
    [1],
    { 1: 'Sala 1' }
  );
  assert.equal(periodPlan.plan[0].start, periodPlan.plan[1].start);
  assert.equal(periodPlan.plan[0].roomId, periodPlan.plan[1].roomId);

  const input = {
    slots: [{ id: 1, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' }],
    rooms: [{ id: 1 }],
    availability: {},
    preferences: {},
    maxTimeSeconds: 2,
  };
  const lessons = [
    { id: 1, wykladowca_id: 7, grupa_id: 'G1', durationMinutes: 15, tydzien_od: 1, tydzien_do: 5 },
    { id: 2, wykladowca_id: 7, grupa_id: 'G1', durationMinutes: 15, tydzien_od: 6, tydzien_do: 10 },
  ];
  const splitPeriods = await buildAndSolve({ ...input, zajecia: lessons, occurrencePairs: [] });
  assert.equal(splitPeriods.planEntries.length, 2, 'Rozłączne tygodnie powinny współdzielić slot w CP-SAT');

  const overlappingPeriods = await buildAndSolve({
    ...input,
    zajecia: lessons,
    occurrencePairs: [{ firstId: 1, secondId: 2 }],
  });
  assert.equal(overlappingPeriods.planEntries.length, 0, 'Wspólny tydzień powinien zablokować slot w CP-SAT');
  assert.equal(overlappingPeriods.status, 'INFEASIBLE', 'Brak rozwiązania powinien być zwrócony bez wyjątku');

  const groupedResult = await buildAndSolve({
    ...input,
    slots: [
      { id: 1, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' },
      { id: 2, dayOfWeek: 'Poniedzialek', startTime: '08:15', endTime: '08:30' },
    ],
    zajecia: lessons.map((lesson, index) => ({
      ...lesson,
      przedmiot_id: 25,
      typ: 'Laboratorium',
      durationMinutes: 15,
      tydzien_od: index + 1,
      tydzien_do: 5,
      cykl_tygodniowy: 'co_2_tygodnie',
    })),
    occurrencePairs: [],
    groupingPairs: [{ firstId: 1, secondId: 2 }],
  });
  assert.equal(groupedResult.planEntries[0].slot_id, groupedResult.planEntries[1].slot_id);
  assert.equal(groupedResult.planEntries[0].sala_id, groupedResult.planEntries[1].sala_id);
};

run()
  .then(() => console.log('week pattern test passed'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });