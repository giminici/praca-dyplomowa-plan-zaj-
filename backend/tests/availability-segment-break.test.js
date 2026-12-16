const assert = require('assert');
const { solveScheduleWithFallback } = require('../common/scheduler');

const items = [
  {
    id: 501,
    subjectId: 51,
    name: 'Zajęcia A',
    lecturerId: 7,
    lecturer: 'Prowadzący',
    duration: 60,
    type: 'Wykład',
    group: 'A',
    semestr: '3',
    tryb: 'STAC',
    specjalnosc: '',
  },
  {
    id: 502,
    subjectId: 52,
    name: 'Zajęcia B',
    lecturerId: 7,
    lecturer: 'Prowadzący',
    duration: 60,
    type: 'Wykład',
    group: 'B',
    semestr: '3',
    tryb: 'STAC',
    specjalnosc: '',
  },
];

const availability = {
  7: {
    '3|STAC|': {
      explicit: true,
      slots: {
        'Poniedzialek|480': true,
        'Poniedzialek|540': true,
        'Poniedzialek|555': true,
      },
      segmentRanges: { Poniedzialek: [{ start: 480, end: 630 }] },
    },
  },
};

const assertSegmentBreak = async (algorithm) => {
  const result = await solveScheduleWithFallback(
    algorithm,
    items,
    ['Poniedzialek'],
    { Poniedzialek: [480, 540, 555] },
    { studyMode: 'STAC', maxTimeSeconds: 2 },
    availability,
    [101],
    { 101: 'Sala' },
    630
  );

  assert.equal(result.plan.length, 2, `${algorithm}: oba zajęcia powinny zostać zaplanowane`);
  const orderedPlan = [...result.plan].sort((first, second) => first.start - second.start);
  const gap = orderedPlan[1].start - (orderedPlan[0].start + orderedPlan[0].duration);
  assert(gap >= 15, `${algorithm}: w jednym zgłoszonym ciągłym segmencie musi być co najmniej 15 minut przerwy`);
};

const assertExternalPlanBreak = async (algorithm) => {
  const result = await solveScheduleWithFallback(
    algorithm,
    [items[0]],
    ['Poniedzialek'],
    { Poniedzialek: [480, 540, 555] },
    {
      studyMode: 'STAC',
      maxTimeSeconds: 2,
      existingPlanAssignments: [{
        courseId: 999,
        lecturerId: 7,
        day: 'Poniedzialek',
        start: 480,
        end: 540,
      }],
    },
    availability,
    [101],
    { 101: 'Sala' },
    630
  );

  assert.equal(result.plan.length, 1, `${algorithm}: zajęcia powinny zostać zaplanowane obok istniejącego bloku`);
  assert(
    result.plan[0].start >= 555,
    `${algorithm}: między istniejącym blokiem a zajęciami musi pozostać 15 minut przerwy`,
  );
};

const run = async () => {
  await assertSegmentBreak('heuristic');
  await assertSegmentBreak('cp-sat');
  await assertExternalPlanBreak('heuristic');
  await assertExternalPlanBreak('cp-sat');
  console.log('availability segment break test passed');
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
