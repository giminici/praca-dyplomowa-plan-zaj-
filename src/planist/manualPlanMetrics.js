const getEntryId = (entry) => entry?.courseId ?? entry?.sourceId ?? entry?.id ?? entry?.zajecia_id;

const getTimeRange = (value) => {
  const [start, end] = String(value || '').split('-').map((part) => part.trim());
  const toMinutes = (time) => {
    if (!/^\d{2}:\d{2}$/.test(time || '')) return null;
    const [hours, minutes] = time.split(':').map(Number);
    return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
  };
  return { start: toMinutes(start), end: toMinutes(end) };
};

export const calculateManualPlanMetrics = ({
  courses = [],
  entries = [],
  studyMode = 'STAC',
}) => {
  const requiredCourseIds = new Set(courses.map((course) => String(getEntryId(course))));
  const scheduledEntries = entries.filter((entry) => requiredCourseIds.has(String(getEntryId(entry))));
  const scheduledCourseIds = new Set(scheduledEntries.map((entry) => String(getEntryId(entry))));
  const hardTotal = requiredCourseIds.size;
  const hardOk = scheduledCourseIds.size;

  const entriesByDay = new Map();
  scheduledEntries.forEach((entry) => {
    const range = getTimeRange(entry.time);
    if (range.start == null || range.end == null || range.end < range.start) return;
    const day = String(entry.day || '');
    if (!entriesByDay.has(day)) entriesByDay.set(day, []);
    entriesByDay.get(day).push({
      start: range.start,
      duration: range.end - range.start,
    });
  });

  const breakMinutes = studyMode === 'STAC' ? 15 : 8;
  let softTotal = scheduledEntries.length;
  let softOk = scheduledEntries.filter((entry) => {
    const { start } = getTimeRange(entry.time);
    return start != null && start < 17 * 60;
  }).length;

  entriesByDay.forEach((dayEntries) => {
    const sortedEntries = [...dayEntries].sort((left, right) => left.start - right.start);
    const gaps = Math.max(0, sortedEntries.length - 1);
    if (gaps === 0) return;

    softTotal += gaps;
    const excessiveGapMinutes = sortedEntries.slice(0, -1).reduce((total, entry, index) => {
      const gap = sortedEntries[index + 1].start - (entry.start + entry.duration);
      return total + Math.max(0, gap - breakMinutes);
    }, 0);
    softOk += Math.max(0, gaps - excessiveGapMinutes);
  });

  return {
    hard: { ok: hardOk, total: hardTotal },
    hardOkPct: hardTotal > 0 ? Math.round((hardOk / hardTotal) * 100) : 100,
    soft: { ok: softOk, total: softTotal },
    softOkPct: softTotal > 0 ? Math.max(0, Math.round((softOk / softTotal) * 100)) : 100,
  };
};
