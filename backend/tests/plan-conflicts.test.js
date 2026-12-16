const assert = require('assert');
const {
  formatScheduleConflictContext,
  findConflictsInOtherPlans,
  findLecturerConflictsInEntries,
  findScheduleConflictsInEntries,
  findScheduleConflictsInCurrentPlans,
} = require('../common/plan-conflicts');

assert.equal(
  formatScheduleConflictContext({ semesters: ['6'], specialization: 'CTS' }, { semester: '2' }),
  'semestrze 6, na specjalności CTS'
);
assert.equal(
  formatScheduleConflictContext({}, { semester: '3', specialization: 'Ogólne' }),
  'semestrze 3, na specjalności ogólnej'
);

const candidate = {
  day: 'Poniedziałek',
  time: '09:00 - 10:00',
  lecturerId: 12,
  roomId: 4,
  group: ['G1'],
  semester: '2',
  planEntryId: 99,
  tydzien_od: 1,
  tydzien_do: 10,
  cykl_tygodniowy: 'co_tydzien',
};

const rows = [
  {
    planId: 1,
    entryId: 99,
    day: 'Poniedziałek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 8,
    semester: '4',
    name: 'Ten sam wpis',
    lecturerId: 12,
    groups: [],
  },
  {
    planId: 1,
    entryId: 100,
    courseId: 77,
    day: 'Poniedziałek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 8,
    semester: '2',
    name: 'Ten sam semestr',
    lecturerId: 12,
    groups: [],
  },
  {
    planId: 1,
    entryId: 101,
    courseId: 78,
    day: 'Poniedziałek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 8,
    semester: '3',
    name: 'Inny semestr w tym samym planie',
    lecturerId: 12,
    groups: [],
  },
  {
    planId: 2,
    courseId: 76,
    day: 'Poniedzialek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 6,
    semester: '4',
    name: 'Zajęcia wspólne',
    lecturerId: 12,
    groups: [],
  },
  {
    planId: 3,
    day: 'Wtorek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 4,
    semester: '5',
    name: 'Inny dzień',
    lecturerId: 12,
    groups: ['G1'],
  },
  {
    planId: 4,
    day: 'Poniedziałek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 8,
    semester: '6',
    name: 'Inne zasoby',
    lecturerId: 20,
    groups: ['G2'],
  },
  {
    planId: 5,
    day: 'Poniedziałek',
    startTime: '09:30:00',
    endTime: '10:30:00',
    roomId: 8,
    semester: '7',
    name: 'Inny tydzień',
    lecturerId: 12,
    groups: [],
    tydzien_od: 11,
    tydzien_do: 20,
    cykl_tygodniowy: 'co_tydzien',
  },
  {
    planId: 6,
    entryId: 106,
    day: 'Poniedziałek',
    startTime: '09:45:00',
    endTime: '10:15:00',
    roomId: 8,
    semester: '8',
    name: 'Ta sama grupa',
    lecturerId: 20,
    groups: ['G1'],
  },
];

const lecturerConflicts = findLecturerConflictsInEntries(candidate, [
  {
    planEntryId: 100,
    courseId: 77,
    day: 'Poniedzialek',
    time: '09:30 - 10:30',
    lecturerId: 12,
    name: 'Kolizja',
    tydzien_od: 1,
    tydzien_do: 10,
  },
  {
    planEntryId: 101,
    courseId: 78,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    lecturerId: 20,
    name: 'Inny prowadzący',
  },
  {
    planEntryId: 102,
    courseId: 79,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    lecturerId: 12,
    name: 'Inny tydzień',
    tydzien_od: 11,
    tydzien_do: 20,
    cykl_tygodniowy: 'co_tydzien',
  },
]);
assert.deepEqual(lecturerConflicts.map((conflict) => conflict.name), ['Kolizja']);
assert.equal(
  lecturerConflicts[0].planEntryId,
  100,
  'Konflikt powinien przekazać identyfikator dokładnego wpisu do okna zamiany'
);
assert.deepEqual(findLecturerConflictsInEntries(
  { ...candidate, planId: 7, planEntryId: null, courseId: 76 },
  [
    { planId: 7, courseId: 76, day: 'Poniedziałek', time: '09:00 - 10:00', lecturerId: 12, name: 'Ten sam wpis' },
    { planId: 7, courseId: 77, day: 'Poniedziałek', time: '09:30 - 10:30', lecturerId: 12, name: 'Kolizja' },
  ]
).map((conflict) => conflict.name), ['Kolizja']);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    planId: 7,
    courseId: 90,
    day: 'Poniedziałek',
    time: '09:15 - 10:15',
    sourceDay: 'Poniedziałek',
    sourceStartTime: '09:00',
    lecturerId: 12,
    roomId: 4,
  },
  [{
    planId: 7,
    courseId: 90,
    day: 'Poniedziałek',
    time: '09:00 - 10:00',
    lecturerId: 12,
    roomId: 4,
    name: 'Ten sam bloczek przed przeniesieniem',
  }]
), []);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    planId: 18,
    courseId: 71,
    day: 'Środa',
    time: '11:30 - 12:30',
    sourceDay: 'Środa',
    sourceStartTime: '12:00',
    roomId: 4,
    group: ['G1'],
  },
  [{
    planId: 18,
    courseId: '71-3',
    day: 'Środa',
    time: '12:00 - 13:00',
    roomId: 4,
    group: ['G1'],
    semester: '3',
    name: 'Ten sam bloczek z identyfikatorem wariantu',
  }]
), []);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    planId: 7,
    courseId: 90,
    day: 'Poniedziałek',
    time: '09:15 - 10:15',
    sourceDay: 'Poniedziałek',
    sourceStartTime: '09:00',
    lecturerId: 12,
    roomId: 4,
  },
  [{
    planId: 7,
    courseId: 91,
    day: 'Poniedziałek',
    time: '09:00 - 10:00',
    lecturerId: 12,
    roomId: 4,
    name: 'Inny bloczek rzeczywiście kolidujący',
  }]
).map((conflict) => conflict.name), ['Inny bloczek rzeczywiście kolidujący']);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    planId: 18,
    courseId: 71,
    day: 'Środa',
    time: '11:30 - 12:30',
    sourceDay: 'Środa',
    sourceStartTime: '12:00',
    roomId: 4,
    group: ['G1'],
  },
  [{
    planId: 18,
    courseId: '72-3',
    day: 'Środa',
    time: '12:00 - 13:00',
    roomId: 4,
    group: ['G1'],
    semester: '3',
    name: 'Inny bloczek w tym samym czasie',
  }]
).map((conflict) => conflict.name), ['Inny bloczek w tym samym czasie']);
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, planId: 7, planEntryId: null, courseId: 80 },
  [
    { planId: 7, courseId: 81, day: 'Poniedzialek', time: '09:30 - 10:30', lecturerId: 12, name: 'Prowadzący' },
    { planId: 7, courseId: 82, day: 'Poniedziałek', time: '09:30 - 10:30', lecturerId: 20, roomId: 4, name: 'Sala' },
    { planId: 7, courseId: 83, day: 'Wtorek', time: '09:30 - 10:30', lecturerId: 12, name: 'Inny dzień' },
  ]
).map((conflict) => [conflict.name, conflict.resources]), [
  ['Prowadzący', ['prowadzący']],
  ['Sala', ['sala']],
]);
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, planId: 7, planEntryId: null },
  [{ day: 'Poniedziałek', time: '09:30 - 10:30', lecturerId: 12, name: 'Brak id kursu' }],
  { ignoreMatchingCourse: true }
).map((conflict) => conflict.name), ['Brak id kursu']);
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, planId: 7, planEntryId: null },
  [
    { planId: 8, day: 'Poniedziałek', time: '09:30 - 10:30', lecturerId: 12, roomId: 4, group: ['G1'], name: 'Prowadzący' },
    { planId: 9, day: 'Poniedziałek', time: '09:30 - 10:30', lecturerId: 20, roomId: 4, group: ['G1'], name: 'Tylko sala i grupa' },
  ],
  { resources: ['prowadzący'] }
).map((conflict) => [conflict.name, conflict.resources]), [
  ['Prowadzący', ['prowadzący']],
]);
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, planId: 7, courseId: 80, lecturerId: 20, roomId: 8 },
  [{
    planId: 8,
    courseId: 81,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '5',
    group: ['G1'],
    name: 'Ta sama nazwa grupy w innym semestrze',
  }]
), []);
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, planId: 7, courseId: 80, lecturerId: 20, roomId: 8 },
  [{
    planId: 8,
    courseId: 82,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '2',
    group: ['G1'],
    name: 'Ta sama grupa w tym samym semestrze',
  }]
).map((conflict) => conflict.resources), [['grupa']]);
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, planId: 7, courseId: 83, lecturerId: 20, roomId: 8, group: [], students: new Set([4, 9]) },
  [{
    planId: 8,
    courseId: 84,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '6',
    group: [],
    students: [9],
    name: 'Wspólny student',
  }]
).map((conflict) => conflict.resources), [['studenci']]);

const classifiedConflict = findScheduleConflictsInEntries(
  {
    ...candidate,
    planId: 7,
    time: '09:00 - 10:00',
  },
  [{
    planId: 7,
    courseId: 85,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    lecturerId: 12,
    roomId: 4,
    group: ['G1'],
    semester: '2',
  }]
)[0];
assert.deepEqual(classifiedConflict.types.map(({ code, severity }) => [code, severity]), [
  ['LECTURER_DOUBLE_BOOKED', 'critical'],
  ['ROOM_DOUBLE_BOOKED', 'critical'],
  ['GROUP_DOUBLE_BOOKED', 'critical'],
]);
assert.equal(classifiedConflict.severity, 'critical');
assert.equal(classifiedConflict.overlap, '09:30 - 10:00');
assert.deepEqual(findScheduleConflictsInEntries(
  { ...candidate, time: 'not-a-time' },
  [{ ...rows[1], time: '09:30 - 10:30' }]
), []);

assert.deepEqual(findScheduleConflictsInEntries(
  {
    ...candidate,
    planId: 7,
    courseId: 83,
    type: 'wykład',
    roomId: 8,
    group: [],
  },
  [{
    planId: 8,
    courseId: 84,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '2',
    group: ['G1'],
    roomId: 8,
    type: 'laboratorium',
    name: 'Laboratorium G1',
  }]
)[0].groups, ['G1']);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    ...candidate,
    planId: 7,
    courseId: 85,
    type: 'wykład',
    specialization: '',
    semester: '2',
    studyMode: 'STAC',
  },
  [{
    planId: 8,
    courseId: 86,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '2',
    studyMode: 'STAC',
    specialization: 'INF',
    type: 'laboratorium',
    name: 'Laboratorium tego samego roku',
  }]
).map((conflict) => conflict.resources), [['studenci']]);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    ...candidate,
    planId: 7,
    courseId: 87,
    lecturerId: 12,
    roomId: 9,
  },
  [{
    planId: 8,
    courseId: 88,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '2',
    lecturerId: 12,
    roomId: 279,
    name: 'Ten sam prowadzący, inna sala',
  }]
).map((conflict) => conflict.resources), [['prowadzący']]);
assert.deepEqual(findScheduleConflictsInEntries(
  {
    ...candidate,
    planId: 7,
    courseId: 89,
    lecturerId: 12,
    roomId: 9,
  },
  [{
    planId: 8,
    courseId: 90,
    day: 'Poniedziałek',
    time: '09:30 - 10:30',
    semester: '2',
    lecturerId: 13,
    roomId: 279,
    name: 'Różni prowadzący i różne sale',
  }]
).map((conflict) => conflict.resources), []);

let queryArguments;
const queryable = {
  async query(sql, params) {
    assert.match(sql, /pz\.start_time < \$2::time/);
    assert.match(sql, /pz\.end_time > \$1::time/);
    queryArguments = params;
    const selectedPlanIds = Array.isArray(params[2])
      ? params[2]
      : Array.isArray(params[3])
        ? params[3]
        : null;
    const selectedRows = selectedPlanIds
      ? rows.filter((row) => selectedPlanIds.includes(row.planId))
      : rows;
    return { rows: selectedRows };
  },
};

findConflictsInOtherPlans(queryable, { planId: 1, candidate }).then((conflicts) => {
  assert.deepEqual(queryArguments, ['09:00', '10:00']);
  assert.deepEqual(conflicts.map((conflict) => conflict.semesters), [['4']]);
  assert.deepEqual(conflicts[0].resources, ['prowadzący']);
  assert.equal(conflicts.find((conflict) => conflict.name === 'Zajęcia wspólne').semesters[0], '4');
  return findConflictsInOtherPlans(queryable, {
    planId: 1,
    ignoreMatchingCourse: true,
    candidate: { ...candidate, courseId: 76 },
  });
}).then((conflicts) => {
  assert.equal(conflicts.some((conflict) => conflict.courseId === 76), false);
  assert.deepEqual(conflicts, []);
  return findConflictsInOtherPlans(queryable, {
    planId: 1,
    planIds: [2],
    candidate,
  });
}).then((conflicts) => {
  assert.deepEqual(queryArguments, ['09:00', '10:00', [2]]);
  assert.deepEqual(conflicts.map((conflict) => conflict.name), ['Zajęcia wspólne']);
  return findConflictsInOtherPlans(queryable, {
    planId: 1,
    planIds: [1],
    includeSamePlan: true,
    candidate,
  });
}).then((conflicts) => {
  assert.deepEqual(queryArguments, ['09:00', '10:00', [1]]);
  assert.deepEqual(conflicts.map((conflict) => conflict.name), [
    'Ten sam semestr',
    'Inny semestr w tym samym planie',
  ]);
  const activeEntryIdsQueryable = {
    async query(sql, params) {
      assert.match(sql, /pz\.id_plan_zajec = ANY\(\$4::int\[\]\)/);
      assert.match(sql, /pz\.plan_id = ANY\(\$5::int\[\]\)/);
      assert.deepEqual(params, ['09:00', '10:00', 85, [201, 202], [2, 3]]);
      return { rows: [] };
    },
  };
  return findConflictsInOtherPlans(activeEntryIdsQueryable, {
    planId: 1,
    planIds: [2, 3],
    entryIds: [201, 202],
    candidate: { ...candidate, courseId: 85 },
  });
}).then((conflicts) => {
  assert.deepEqual(conflicts, []);
  return findConflictsInOtherPlans(queryable, { planId: 1, planIds: [], candidate });
}).then((conflicts) => {
  assert.deepEqual(conflicts, []);
  return findScheduleConflictsInCurrentPlans(queryable, {
    planId: 1,
    planIds: [1],
    candidate: { ...candidate, planId: 1, courseId: 77 },
    reportEntries: [{
      planId: 1,
      planEntryId: 100,
      courseId: 77,
      day: 'Poniedziałek',
      time: '09:30 - 10:30',
      lecturerId: 12,
      name: 'Ten sam semestr',
    }],
  });
}).then((conflicts) => {
  assert.deepEqual(conflicts.map((conflict) => conflict.name), [
    'Ten sam semestr',
    'Inny semestr w tym samym planie',
  ]);
  const activePlansQueryable = {
    async query(sql) {
      if (sql.includes('SELECT p.id_plan')) {
        return {
          rows: [{
            id_plan: 8,
            data_utworzenia: '2026-01-01T10:00:00Z',
            zawartosc: {
              results: {
                '2|STAC|A': {
                  plan: [{
                    courseId: 88,
                    day: 'Poniedziałek',
                    time: '09:30 - 10:30',
                    lecturerId: 12,
                    name: 'Prowadzący zmieniony w raporcie',
                  }],
                },
              },
            },
          }],
        };
      }
      return { rows: [] };
    },
  };
  return findScheduleConflictsInCurrentPlans(activePlansQueryable, {
    planId: 9,
    candidate: { ...candidate, planId: 9, studyMode: 'STAC' },
  });
}).then((conflicts) => {
  assert.deepEqual(conflicts.map((conflict) => conflict.name), [
    'Prowadzący zmieniony w raporcie',
  ]);
  const crossModeQueryable = {
    async query(sql, params) {
      if (sql.includes('SELECT p.id_plan')) {
        return {
          rows: [
            {
              id_plan: 18,
              data_utworzenia: '2026-02-01T10:00:00Z',
              zawartosc: {
                results: {
                  '2|STAC|A': {
                    plan: [{
                      planEntryId: 301,
                      courseId: 88,
                      semester: '2',
                      day: 'Poniedziałek',
                      time: '09:30 - 10:30',
                      roomId: 8,
                      name: 'Aktywny plan stacjonarny',
                    }],
                  },
                },
              },
            },
            {
              id_plan: 19,
              data_utworzenia: '2026-02-02T10:00:00Z',
              zawartosc: {
                results: {
                  '2|NSTAC|A': {
                    plan: [{
                      planEntryId: 302,
                      courseId: 89,
                      semester: '2',
                      day: 'Poniedziałek',
                      time: '09:30 - 10:30',
                      lecturerId: 12,
                      name: 'Aktywny plan niestacjonarny',
                    }],
                  },
                },
              },
            },
          ],
        };
      }
      assert.match(sql, /pz\.id_plan_zajec = ANY\(\$4::int\[\]\)/);
      assert.deepEqual(params.slice(0, 3), ['09:00', '10:00', 85]);
      assert.deepEqual([...params[3]].sort(), [301, 302]);
      assert.deepEqual([...params[4]].sort(), [18, 19, 20]);
      return {
        rows: [{
          planId: 18,
          entryId: 301,
          courseId: 88,
          day: 'Poniedziałek',
          startTime: '09:30:00',
          endTime: '10:30:00',
          semester: '2',
          lecturerId: 12,
          roomId: 8,
          name: 'Aktywny plan stacjonarny',
        }],
      };
    },
  };
  return findScheduleConflictsInCurrentPlans(crossModeQueryable, {
    planId: 20,
    candidate: {
      ...candidate,
      planEntryId: null,
      planId: 20,
      courseId: 85,
      lecturerId: 12,
      roomId: 8,
      studyMode: 'STAC',
    },
  });
}).then((conflicts) => {
  assert.equal(conflicts.length, 2, 'report and database duplicates should merge while separate plan conflicts remain');
  assert.deepEqual(
    conflicts.find((conflict) => Number(conflict.planId) === 18).resources,
    ['sala', 'prowadzący']
  );
  assert.deepEqual(
    conflicts.find((conflict) => Number(conflict.planId) === 19).resources,
    ['prowadzący']
  );
  const studentConflictQueryable = {
    async query(sql, params) {
      assert.match(sql, /scheduled_enrollment\.student_id = candidate_enrollment\.student_id/);
      assert.match(sql, /candidate_enrollment\.zajecia_id = \$3::int/);
      assert.deepEqual(params, ['09:00', '10:00', 85]);
      return {
        rows: [{
          planId: 2,
          courseId: 86,
          day: 'Poniedziałek',
          startTime: '09:30:00',
          endTime: '10:30:00',
          semester: '2',
          lecturerId: 20,
          roomId: 4,
          groups: ['G1'],
          name: 'Zajęcia wspólne ze studentem',
          studentConflict: true,
        }],
      };
    },
  };
  return findConflictsInOtherPlans(studentConflictQueryable, {
    planId: 1,
    candidate: { ...candidate, courseId: '85-2' },
  });
}).then((conflicts) => {
  assert.deepEqual(
    conflicts.map((conflict) => conflict.resources),
    [['sala', 'grupa', 'studenci']],
    'Kolizje sal, grup i studentów powinny być zachowane'
  );
  return findScheduleConflictsInCurrentPlans(queryable, {
    planId: 1,
    planIds: [1],
    candidate: { ...candidate, planId: 1, planEntryId: null, courseId: 90, lecturerId: 99 },
    reportEntries: [{
      planId: 1,
      courseId: 91,
      day: 'Poniedziałek',
      time: '09:30 - 10:30',
      lecturerId: 20,
      roomId: 4,
      group: ['G1'],
      semester: '2',
      name: 'Kolizja zasobów w tym samym planie',
    }],
  });
}).then((conflicts) => {
  assert.deepEqual(conflicts[0].resources, ['sala', 'grupa']);
  return findScheduleConflictsInCurrentPlans({
    async query(sql) {
      assert.match(sql, /pz\.plan_id = ANY/);
      return {
        rows: [{
          planId: 2,
          entryId: 202,
          courseId: 91,
          day: 'Poniedziałek',
          startTime: '09:30:00',
          endTime: '10:30:00',
          roomId: 4,
          semester: '2',
          lecturerId: 20,
          groups: ['G1'],
          name: 'Wpis z identyfikatorem bazy',
        }],
      };
    },
  }, {
    planId: 1,
    planIds: [1, 2],
    candidate: {
      ...candidate,
      planId: 1,
      courseId: 90,
      lecturerId: 99,
    },
    reportEntries: [{
      planId: 2,
      courseId: 91,
      day: 'Poniedziałek',
      time: '09:30 - 10:30',
      roomId: 4,
      group: ['G1'],
      semester: '2',
      lecturerId: 20,
      name: 'Ten sam wpis z raportu bez id',
    }],
  });
}).then((conflicts) => {
  const blocker = conflicts.find((conflict) => conflict.planId === 2);
  assert.equal(blocker?.entryId, 202);
  assert.equal(blocker?.planEntryId, 202);
  console.log('Testy ujednoliconego wykrywania kolizji zakończone powodzeniem.');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
