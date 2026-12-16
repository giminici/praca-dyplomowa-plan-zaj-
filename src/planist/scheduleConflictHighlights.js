const normalizeDay = (value) => String(value || '')
  .trim()
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

const normalizeTime = (value) => {
  const match = String(value || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return '';
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
};

export const getScheduleEntryHighlightKeys = (entry) => {
  if (!entry) return [];
  const keys = [];
  const planEntryId = entry.planEntryId ?? entry.id_plan_zajec;
  const courseId = entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id;
  if (planEntryId != null) keys.push(`plan-entry:${planEntryId}`);
  if (courseId != null) keys.push(`course:${courseId}`);
  const day = normalizeDay(entry.day ?? entry.day_of_week ?? entry.dayOfWeek);
  const time = normalizeTime(entry.time ?? entry.startTime ?? entry.sourceStart);
  if (day && time) keys.push(`location:${day}|${time}`);
  return keys;
};

export const matchesScheduleEntryConflict = (entry, conflict) => {
  if (!entry || !conflict) return false;
  const entryKeys = new Set(getScheduleEntryHighlightKeys(entry));
  return [conflict.left, conflict.right].some((conflictEntry) => (
    getScheduleEntryHighlightKeys(conflictEntry).some((key) => entryKeys.has(key))
  ));
};

export const getScheduleEntryConflict = (entry, conflicts) => {
  const matchingConflicts = (Array.isArray(conflicts) ? conflicts : [])
    .filter((conflict) => matchesScheduleEntryConflict(entry, conflict));
  if (matchingConflicts.length === 0) return null;

  const entryId = entry?.planEntryId ?? entry?.id_plan_zajec;
  if (entryId != null) {
    const exactEntryConflict = matchingConflicts.find((conflict) => (
      [conflict.left, conflict.right].some((conflictEntry) => (
        conflictEntry?.planEntryId != null
        && String(conflictEntry.planEntryId) === String(entryId)
      ))
    ));
    if (exactEntryConflict) return exactEntryConflict;
  }

  const locationKey = getScheduleEntryHighlightKeys(entry)
    .find((key) => key.startsWith('location:'));
  if (locationKey) {
    const exactLocationConflict = matchingConflicts.find((conflict) => (
      [conflict.left, conflict.right].some((conflictEntry) => (
        getScheduleEntryHighlightKeys(conflictEntry).includes(locationKey)
      ))
    ));
    if (exactLocationConflict) return exactLocationConflict;
  }

  return matchingConflicts[0];
};
