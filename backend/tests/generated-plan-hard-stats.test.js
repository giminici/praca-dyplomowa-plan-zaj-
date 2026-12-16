const assert = require('node:assert/strict');
const test = require('node:test');
const {
  addScheduledHardConstraint,
  calculateGeneratedPlanSoftStats,
  getScheduledHardConstraintWeight,
} = require('../common/generated-plan-hard-stats');

test('adding a missing class increases fulfilled hard constraints and percentage', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 2, total: 4 },
    hardOkPct: 50,
    hardCoursesOkPct: 50,
    hardStudentAssignmentsOkPct: 50,
    soft: { ok: 1, total: 2 },
  }, 1);

  assert.deepEqual(stats, {
    hard: { ok: 3, total: 4 },
    hardOkPct: 75,
    soft: { ok: 1, total: 2 },
  });
});

test('student assignment weight increments fulfilled constraints without exceeding total', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 7, total: 10 },
    hardOkPct: 70,
    hardStudentAssignments: { ok: 7, total: 10 },
    hardCourses: { ok: 1, total: 3 },
  }, 5);

  assert.equal(stats.hard.ok, 10);
  assert.equal(stats.hard.total, 10);
  assert.equal(stats.hardOkPct, 100);
  assert.deepEqual(stats.hardStudentAssignments, { ok: 10, total: 10 });
  assert.deepEqual(stats.hardCourses, { ok: 2, total: 3 });
});

test('adding a non-unscheduled course does not change the per-course count', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 2, total: 4 },
    hardOkPct: 50,
    hardCourses: { ok: 1, total: 3 },
  }, 1, null, 0);

  assert.deepEqual(stats.hardCourses, { ok: 1, total: 3 });
});

test('small improvements remain visible for large generated plans', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 900, total: 1000 },
    hardOkPct: 90,
  }, 1);

  assert.equal(stats.hard.ok, 901);
  assert.equal(stats.hardOkPct, 90.1);
});

test('completing the last unscheduled class raises the hard-constraint score to 100%', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 93, total: 100 },
    hardOkPct: 93,
  }, 3.55, 0);

  assert.equal(stats.hard.ok, 100);
  assert.equal(stats.hard.total, 100);
  assert.equal(stats.hardOkPct, 100);
});

test('completing the last unscheduled class reaches 100% even if its weight is unavailable', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 93, total: 100 },
    hardOkPct: 93,
  }, 0, 0);

  assert.equal(stats.hard.ok, 100);
  assert.equal(stats.hard.total, 100);
  assert.equal(stats.hardOkPct, 100);
});

test('hard-constraint score reflects the remaining unscheduled classes until the last is added', () => {
  const stats = addScheduledHardConstraint({
    hard: { ok: 93, total: 100 },
    hardOkPct: 93,
  }, 3.55, 1);

  assert.equal(stats.hard.ok, 96.55);
  assert.equal(stats.hard.total, 100);
  assert.equal(stats.hardOkPct, 96.55);
});

test('invalid increments do not change statistics', () => {
  const stats = { hard: { ok: 1, total: 2 }, hardOkPct: 50 };

  assert.equal(addScheduledHardConstraint(stats, 0), stats);
  assert.equal(addScheduledHardConstraint(stats, Number.NaN), stats);
});

test('legacy generated entries use their enrollment count when stored weight is missing', () => {
  assert.equal(getScheduledHardConstraintWeight({ id: 12 }, { studentCount: 18 }), 18);
  assert.equal(getScheduledHardConstraintWeight({ id: 13 }, { studentCount: 0 }), 1);
});

test('generated entries use the weight calculated by the scheduler', () => {
  assert.equal(
    getScheduledHardConstraintWeight({ hardConstraintWeight: 24 }, { studentCount: 18 }),
    24
  );
});

test('manual changes recalculate late-hour and window soft constraints from the updated schedule', () => {
  const stats = calculateGeneratedPlanSoftStats({
    soft: { ok: 1, total: 2 },
    softOkPct: 50,
    softRules: { lateEnabled: true, windowsEnabled: true, studyMode: 'STAC' },
  }, [
    { day: 'Poniedziałek', time: '08:00 - 09:00' },
    { day: 'Poniedziałek', time: '09:15 - 10:15' },
    { day: 'Wtorek', time: '18:00 - 19:00' },
  ]);

  assert.deepEqual(stats.soft, { ok: 3, total: 4 });
  assert.equal(stats.softOkPct, 75);
});

test('manual changes recalculate the configured time range and same-group max gap', () => {
  const stats = calculateGeneratedPlanSoftStats({
    soft: { ok: 0, total: 0 },
    softRules: {
      lateEnabled: false,
      windowsEnabled: false,
      maxWindowMinutes: 30,
      preferredTimeRange: { start: 480, end: 540 },
      studyMode: 'STAC',
    },
  }, [
    { courseId: 21, day: 'Poniedziałek', time: '08:00 - 09:00', group: ['A'], semestr: '1', tryb: 'STAC' },
    { courseId: 22, day: 'Poniedziałek', time: '10:00 - 11:00', group: ['A'], semestr: '1', tryb: 'STAC' },
  ]);

  assert.deepEqual(stats.soft, { ok: 1, total: 3 });
  assert.equal(stats.softOkPct, 33);
});
