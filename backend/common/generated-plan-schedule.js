const { getCurrentPlanSelections } = require('./current-plan-selections');

const getGeneratedPlanLecturerEntries = (reportRows, lecturerCourseIds) => {
  const courseIds = new Set((lecturerCourseIds || []).map((id) => String(id)));
  const entriesBySlot = new Map();

  (Array.isArray(reportRows) ? reportRows : []).forEach((row) => {
    const report = row?.zawartosc && typeof row.zawartosc === 'object'
      ? row.zawartosc
      : JSON.parse(row?.zawartosc || '{}');
    if (report?.metadata?.manual === true || report?.metadata?.manual === 'true') return;

    Object.values(report?.results || {}).forEach((variant) => {
      (Array.isArray(variant?.plan) ? variant.plan : []).forEach((entry) => {
        const entryCourseIds = [entry.sourceId, entry.courseId, entry.id]
          .filter((id) => id != null)
          .map(String);
        if (!entryCourseIds.some((id) => courseIds.has(id))) return;

        const [startTime = '', endTime = ''] = String(entry.time || '')
          .split('-')
          .map((time) => time.trim().slice(0, 5));
        if (!entry.day || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) return;

        const key = `${String(entry.day).toLocaleLowerCase('pl-PL')}|${startTime}|${endTime}`;
        entriesBySlot.set(key, { day: entry.day, startTime, endTime });
      });
    });
  });

  return [...entriesBySlot.values()];
};

const getCurrentGeneratedPlanLecturerEntries = (planRows, lecturerCourseIds, { semester = 'all', studyMode } = {}) => {
  const normalizedStudyMode = ['NST', 'NSTAC'].includes(String(studyMode || '').trim().toUpperCase())
    ? 'NSTAC'
    : ['ST', 'STAC'].includes(String(studyMode || '').trim().toUpperCase())
      ? 'STAC'
      : null;
  const selections = getCurrentPlanSelections(planRows, semester)
    .filter((selection) => {
      if (!normalizedStudyMode) return true;
      return selection.studyMode === normalizedStudyMode;
    })
    .filter((selection) => !selection.report.metadata?.manual);
  const entriesBySemesterSlot = new Map();
  selections.forEach((selection) => {
    const entries = getGeneratedPlanLecturerEntries([{
      zawartosc: {
        metadata: selection.report.metadata,
        results: { [selection.planKey]: selection.report.results[selection.planKey] },
      },
    }], lecturerCourseIds);
    entries.forEach((entry) => {
      const key = `${selection.semester}|${String(entry.day).toLocaleLowerCase('pl-PL')}|${entry.startTime}|${entry.endTime}`;
      entriesBySemesterSlot.set(key, { ...entry, semester: selection.semester });
    });
  });
  return [...entriesBySemesterSlot.values()];
};

module.exports = {
  getCurrentGeneratedPlanLecturerEntries,
  getGeneratedPlanLecturerEntries,
};
