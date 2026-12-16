const { calculateSoftConstraintStats } = require('./soft-constraint-stats');

const addScheduledHardConstraint = (
  stats,
  increment,
  remainingUnscheduledCount = null,
  courseIncrement = 1
) => {
  if (!stats) return stats;

  const percentage = (ok, total) => (
    total > 0 ? Number(((ok / total) * 100).toFixed(2)) : 100
  );
  const currentTotal = Number(stats.hard?.total);
  const total = Number.isFinite(currentTotal)
    ? currentTotal
    : Number.isFinite(increment) && increment > 0
      ? increment
      : 0;
  const currentOk = Number(stats.hard?.ok);
  const isComplete = remainingUnscheduledCount === 0;
  if (!isComplete && (!Number.isFinite(increment) || increment <= 0)) return stats;
  const ok = isComplete
    ? total
    : Math.min(total, Math.max(0, Number.isFinite(currentOk) ? currentOk : 0) + increment);

  const updatedStats = {
    ...stats,
    hard: { ...stats.hard, ok, total },
    hardOkPct: percentage(ok, total),
  };
  delete updatedStats.hardCoursesOkPct;
  delete updatedStats.hardStudentAssignmentsOkPct;
  if (stats.hardStudentAssignments) {
    updatedStats.hardStudentAssignments = { ...updatedStats.hard };
  }
  if (stats.hardCourses) {
    const courseTotal = Number(stats.hardCourses.total) || 0;
    const courseDelta = Number.isFinite(courseIncrement) && courseIncrement > 0
      ? courseIncrement
      : 0;
    const courseOk = Math.min(
      courseTotal,
      Math.max(0, Number(stats.hardCourses.ok) || 0) + courseDelta
    );
    updatedStats.hardCourses = { ...stats.hardCourses, ok: courseOk, total: courseTotal };
  }
  return updatedStats;
};

const getScheduledHardConstraintWeight = (unscheduledEntry, course) => {
  const storedWeight = Number(unscheduledEntry?.hardConstraintWeight);
  if (unscheduledEntry?.hardConstraintWeight != null && Number.isFinite(storedWeight) && storedWeight > 0) {
    return storedWeight;
  }

  const enrolledStudents = Number(course?.studentCount);
  return Number.isFinite(enrolledStudents) && enrolledStudents > 0 ? enrolledStudents : 1;
};

const calculateGeneratedPlanSoftStats = (stats, entries) => {
  if (!stats) return stats;
  const rules = stats.softRules || {
    lateEnabled: true,
    windowsEnabled: true,
    studyMode: 'STAC',
  };
  const plan = entries.map((entry) => {
    const [startValue = '', endValue = ''] = String(entry.time || '').split('-').map((part) => part.trim());
    const toMinutes = (value) => {
      const match = String(value).match(/^(\d{1,2}):(\d{2})$/);
      if (!match) return null;
      return Number(match[1]) * 60 + Number(match[2]);
    };
    const start = Number.isFinite(entry.start) ? Number(entry.start) : toMinutes(startValue);
    const end = toMinutes(endValue);
    if (start == null || end == null || end <= start) return null;
    return {
      courseId: entry.courseId ?? entry.sourceId ?? entry.planEntryId,
      day: entry.day,
      start,
      duration: end - start,
      group: entry.group ?? entry.groups,
      students: entry.students ?? entry.studentIds,
      semestr: entry.semestr ?? entry.semester,
      tryb: entry.tryb ?? entry.studyMode,
      specjalnosc: entry.specjalnosc ?? entry.specialization,
    };
  }).filter(Boolean);
  return {
    ...stats,
    ...calculateSoftConstraintStats(plan, rules),
  };
};

module.exports = {
  addScheduledHardConstraint,
  calculateGeneratedPlanSoftStats,
  getScheduledHardConstraintWeight,
};
