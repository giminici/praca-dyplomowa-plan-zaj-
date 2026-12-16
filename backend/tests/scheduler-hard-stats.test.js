const assert = require('node:assert/strict');
const test = require('node:test');
const { calculatePlanStats } = require('../common/scheduler');

test('hard-constraint stats expose one percentage alongside detailed counts', () => {
  const stats = calculatePlanStats(
    [{
      courseId: 1,
      day: 'Poniedzialek',
      start: 480,
      duration: 60,
      lecturerId: 11,
      students: new Set([101, 102]),
    }],
    [
      { id: 1, lecturerId: 11, duration: 60, students: new Set([101, 102]) },
      { id: 2, lecturerId: 12, duration: 60, students: new Set() },
    ],
    {}
  );

  assert.equal(stats.hardOkPct, 100);
  assert.deepEqual(stats.hardStudentAssignments, { ok: 2, total: 2 });
  assert.deepEqual(stats.hardCourses, { ok: 1, total: 2 });
  assert.equal('hardCoursesOkPct' in stats, false);
  assert.equal('hardStudentAssignmentsOkPct' in stats, false);
});

test('hard-constraint percentage falls back to scheduled courses when there are no students', () => {
  const stats = calculatePlanStats(
    [{
      courseId: 1,
      day: 'Poniedzialek',
      start: 480,
      duration: 60,
      lecturerId: 11,
    }],
    [
      { id: 1, lecturerId: 11, duration: 60, students: new Set() },
      { id: 2, lecturerId: 12, duration: 60, students: new Set() },
    ],
    {}
  );

  assert.equal(stats.hardOkPct, 50);
  assert.equal('hardCoursesOkPct' in stats, false);
  assert.equal('hardStudentAssignmentsOkPct' in stats, false);
});
