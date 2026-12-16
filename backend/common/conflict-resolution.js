const { getSemesterNumbers } = require('./utils');
const { normalizePlanSpecialization } = require('./manual-plan-specialization');
const { haveOverlappingOccurrences } = require('./scheduler');
const { findScheduleConflictsInEntries, getEntryCourseId, normalizeCourseId } = require('./plan-conflicts');

const DAYS = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];

const toMinutes = (value) => {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

const formatTime = (minutes) => (
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
);

const getScheduleEntryTime = (entry) => entry.time
  || (entry.startTime && entry.endTime ? `${entry.startTime} - ${entry.endTime}` : '');

const normalizeDay = (value) => {
  const normalized = String(value || '')
    .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase();
  const aliases = {
    monday: 'poniedzialek',
    tuesday: 'wtorek',
    wednesday: 'sroda',
    thursday: 'czwartek',
    friday: 'piatek',
    saturday: 'sobota',
    sunday: 'niedziela',
  };
  return aliases[normalized] || normalized;
};

const parseAvailability = (value) => {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || value.trim() === '') return {};
  return JSON.parse(value);
};

const normalizeMode = (value) => (
  ['NST', 'NSTAC'].includes(String(value || '').trim().toUpperCase()) ? 'NSTAC' : 'STAC'
);

const getAvailabilityPriority = (candidate, row) => {
  if (normalizeMode(row.tryb_studiow ?? row.studyMode) !== normalizeMode(candidate.studyMode ?? candidate.tryb)) {
    return null;
  }

  const itemSemesters = getSemesterNumbers(candidate.semester ?? candidate.semestr).map(String);
  const rowSemester = String(row.semestr_numer ?? row.semester ?? '').trim().toUpperCase();
  const annual = rowSemester === 'ALL';
  if (!annual && !itemSemesters.includes(rowSemester)) return null;

  const itemSpecialization = normalizePlanSpecialization(
    candidate.specialization ?? candidate.specjalnosc
  );
  const rowSpecialization = normalizePlanSpecialization(row.specjalnosc ?? row.specialization);
  if (annual && rowSpecialization) return null;
  if (rowSpecialization && rowSpecialization !== itemSpecialization) return null;
  if (!itemSpecialization && rowSpecialization) return null;

  if (annual) return 0;
  return rowSpecialization ? 1 : 2;
};

const getSelectedAvailability = (candidate, availabilityRows) => {
  const selectedRow = (Array.isArray(availabilityRows) ? availabilityRows : [])
    .map((row) => ({ row, priority: getAvailabilityPriority(candidate, row) }))
    .filter(({ priority }) => priority != null)
    .sort((left, right) => (
      left.priority - right.priority
      || Number(Boolean(right.row.is_proposed)) - Number(Boolean(left.row.is_proposed))
      || new Date(right.row.submitted_at || 0) - new Date(left.row.submitted_at || 0)
    ))[0]?.row;
  return selectedRow ? parseAvailability(selectedRow.availability) : null;
};

const hasDeclaredAvailability = (candidate, availabilityRows = []) => {
  const availability = getSelectedAvailability(candidate, availabilityRows);
  if (!availability) return false;
  return Object.values(availability).some((config) => (
    config?.enabled !== false
    && Array.isArray(config?.segments)
    && config.segments.some((segment) => {
      const start = toMinutes(segment?.start);
      const end = toMinutes(segment?.end);
      return start != null && end != null && end > start;
    })
  ));
};

const isLecturerAvailableAt = (candidate, day, start, end, availabilityRows = []) => {
  const availability = getSelectedAvailability(candidate, availabilityRows);
  if (!availability) return true;
  const hasDeclaredSegments = Object.values(availability)
    .some((config) => Array.isArray(config?.segments) && config.segments.length > 0);
  if (!hasDeclaredSegments) return true;
  const dayKey = normalizeDay(day);
  const segments = Object.entries(availability)
    .filter(([availableDay, config]) => (
      normalizeDay(availableDay) === dayKey && config?.enabled !== false
    ))
    .flatMap(([, config]) => (Array.isArray(config?.segments) ? config.segments : []))
    .map((segment) => ({
      start: toMinutes(segment?.start),
      end: toMinutes(segment?.end),
    }))
    .filter((segment) => segment.start != null && segment.end != null && segment.end > segment.start);

  return segments.some((segment) => start >= segment.start && end <= segment.end);
};

const hasScheduleTimeOverlap = (candidate, entries) => {
  const [candidateStartText, candidateEndText] = getScheduleEntryTime(candidate)
    .split('-').map((part) => part.trim());
  const candidateStart = toMinutes(candidateStartText);
  const candidateEnd = toMinutes(candidateEndText);
  if (!candidate.day || candidateStart == null || candidateEnd == null || candidateEnd <= candidateStart) {
    return false;
  }

  return (Array.isArray(entries) ? entries : []).some((entry) => {
    if (candidate.planId != null && String(entry.planId) !== String(candidate.planId)) return false;
    if (normalizeDay(entry.day) !== normalizeDay(candidate.day)
      || !haveOverlappingOccurrences(entry, candidate)) return false;

    const sameEntry = candidate.planEntryId != null && entry.planEntryId != null
      ? Number(candidate.planEntryId) === Number(entry.planEntryId)
      : candidate.entryId != null && entry.entryId != null
        ? Number(candidate.entryId) === Number(entry.entryId)
        : getEntryCourseId(candidate) != null
          && normalizeCourseId(getEntryCourseId(candidate)) === normalizeCourseId(getEntryCourseId(entry))
          && normalizeDay(entry.day) === normalizeDay(candidate.sourceDay ?? candidate.day)
          && String(getScheduleEntryTime(entry)).split('-')[0].trim()
            === String(candidate.sourceStartTime ?? candidateStartText);
    if (sameEntry) return false;

    const [entryStartText, entryEndText] = getScheduleEntryTime(entry)
      .split('-').map((part) => part.trim());
    const entryStart = toMinutes(entryStartText);
    const entryEnd = toMinutes(entryEndText);
    return entryStart != null && entryEnd != null
      && Math.max(candidateStart, entryStart) < Math.min(candidateEnd, entryEnd);
  });
};

const inspectMoveResolution = (
  candidate,
  entries,
  availabilityRows,
  destination,
  {
    preventParallel = false,
    allowConflictPlacement = false,
    ignoreLecturerAvailability = false,
  } = {}
) => {
  const start = toMinutes(destination.startTime);
  const end = toMinutes(destination.endTime);
  if (start == null || end == null || end <= start) {
    return { allowed: false, reason: 'Nieprawidłowy termin.' };
  }

  const movedCandidate = {
    ...candidate,
    sourceDay: candidate.sourceDay ?? candidate.day,
    sourceStartTime: candidate.sourceStartTime ?? String(candidate.time || '').split('-')[0].trim(),
    day: destination.day,
    time: `${formatTime(start)} - ${formatTime(end)}`,
  };
  const conflicts = findScheduleConflictsInEntries(movedCandidate, entries).filter((conflict) => {
    if (conflict.planId != null && String(conflict.planId) === String(candidate.planId)) return true;
    return (conflict.resources || []).some((resource) => (
      resource === 'prowadzący' || resource === 'sala' || resource === 'grupa' || resource === 'studenci'
    ));
  });
  if (!allowConflictPlacement && conflicts.length > 0) {
    return { allowed: false, reason: 'Termin koliduje z innymi zajęciami.', conflicts };
  }

  if (preventParallel && hasScheduleTimeOverlap(movedCandidate, entries)) {
    return {
      allowed: false,
      reason: 'Termin nakłada się na inne zajęcia w planie.',
    };
  }

  if (!ignoreLecturerAvailability
    && candidate.lecturerId != null
    && !isLecturerAvailableAt(candidate, destination.day, start, end, availabilityRows)) {
    return { allowed: false, reason: 'Prowadzący nie zadeklarował dostępności w tym terminie.' };
  }

  return { allowed: true };
};

const getOpenSlotSuggestions = (
  candidate,
  entries,
  availabilityRows,
  {
    limit = 8,
    startHour = 7,
    endHour = 22,
    stepMinutes = 15,
    preventParallel = false,
    allowConflictPlacement = false,
    ignoreLecturerAvailability = false,
  } = {}
) => {
  const [originalStartText, originalEndText] = String(candidate.time || '').split('-').map((part) => part.trim());
  const originalStart = toMinutes(originalStartText);
  const originalEnd = toMinutes(originalEndText);
  const duration = originalStart == null || originalEnd == null ? null : originalEnd - originalStart;
  if (!Number.isFinite(duration) || duration <= 0) return [];

  const suggestions = [];
  for (const day of DAYS) {
    for (let start = startHour * 60; start + duration <= endHour * 60; start += stepMinutes) {
      if (normalizeDay(day) === normalizeDay(candidate.day) && start === originalStart) continue;
      const end = start + duration;
      const destination = { day, startTime: formatTime(start), endTime: formatTime(end) };
      const inspection = inspectMoveResolution(candidate, entries, availabilityRows, destination, {
        preventParallel,
        allowConflictPlacement,
        ignoreLecturerAvailability,
      });
      if (!inspection.allowed) continue;
      suggestions.push({
        ...destination,
        distance: (normalizeDay(day) === normalizeDay(candidate.day) ? 0 : 24 * 60)
          + Math.abs(start - originalStart),
      });
    }
  }

  return suggestions
    .sort((left, right) => left.distance - right.distance)
    .slice(0, Math.max(0, limit))
    .map((suggestion) => {
      const sanitizedSuggestion = { ...suggestion };
      delete sanitizedSuggestion.distance;
      return sanitizedSuggestion;
    });
};

module.exports = {
  getOpenSlotSuggestions,
  hasScheduleTimeOverlap,
  hasDeclaredAvailability,
  isLecturerAvailableAt,
  inspectMoveResolution,
};
