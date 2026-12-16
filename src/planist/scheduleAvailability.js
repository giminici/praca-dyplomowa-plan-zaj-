import { normalizeScheduleDay } from './dayOverrides.js';
import {
  getPlannerSemesters,
  isGeneralSpecialization,
  normalizeSpecializationValue,
  normalizeStudyMode,
  parsePlanVariantKey,
} from './planFilters.js';

const getTimeMinutes = (value) => {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
};

export const getScheduleAvailabilitySegments = (availability) => {
  if (!availability || typeof availability !== 'object') return [];

  const segments = [];
  const slotsByDay = new Map();
  const addSlot = (dayValue, timeValue) => {
    const day = normalizeScheduleDay(dayValue);
    const start = getTimeMinutes(timeValue);
    if (!day || start == null) return;
    if (!slotsByDay.has(day)) slotsByDay.set(day, new Set());
    slotsByDay.get(day).add(start);
  };
  const addSegment = (dayValue, startValue, endValue) => {
    const day = normalizeScheduleDay(dayValue);
    const start = getTimeMinutes(startValue);
    const end = getTimeMinutes(endValue);
    if (day && start != null && end != null && end > start) {
      segments.push({ day, start, end });
    }
  };

  Object.entries(availability).forEach(([day, config]) => {
    if (day === 'slots' && config && typeof config === 'object') {
      Object.entries(config).forEach(([slotKey, enabled]) => {
        if (enabled !== true) return;
        const [slotDay, slotTime] = String(slotKey).split('|');
        addSlot(slotDay, slotTime);
      });
      return;
    }
    if (day.includes('|')) {
      if (config === true) {
        const [slotDay, slotTime] = day.split('|');
        addSlot(slotDay, slotTime);
      }
      return;
    }
    if (!config || typeof config !== 'object' || config.enabled === false
      || !Array.isArray(config.segments)) return;
    config.segments.forEach((segment) => addSegment(day, segment?.start, segment?.end));
  });

  slotsByDay.forEach((slotStarts, day) => {
    const sortedSlots = [...slotStarts].sort((left, right) => left - right);
    let start = null;
    let end = null;
    sortedSlots.forEach((slotStart) => {
      if (start == null) {
        start = slotStart;
        end = slotStart + 15;
      } else if (slotStart === end) {
        end += 15;
      } else {
        segments.push({ day, start, end });
        start = slotStart;
        end = slotStart + 15;
      }
    });
    if (start != null) segments.push({ day, start, end });
  });

  return segments;
};

const normalizeAcademicYear = (value) => {
  const match = String(value || '').trim().match(/^(\d{4})\/(\d{2}|\d{4})$/);
  return match
    ? `${match[1]}/${match[2].length === 2 ? `${match[1].slice(0, 2)}${match[2]}` : match[2]}`
    : String(value || '').trim();
};

const getCurrentAcademicYear = () => {
  const now = new Date();
  const year = now.getFullYear();
  return now.getMonth() >= 9 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
};

const firstNonEmpty = (...values) => values.find((value) => (
  value != null && String(value).trim() !== ''
));

export const getScheduleEntryAvailability = (
  records,
  entry,
  {
    planKey = '',
    semester = '',
    studyMode = '',
    specialization = '',
    academicYear = getCurrentAcademicYear(),
  } = {}
) => {
  const planScope = parsePlanVariantKey(planKey);
  const entrySemester = firstNonEmpty(entry?.semester, entry?.semesters, entry?.semestr);
  const semesters = getPlannerSemesters(
    firstNonEmpty(semester, planScope.semester, entrySemester)
  ).map(String);
  const entryMode = normalizeStudyMode(
    firstNonEmpty(studyMode, planScope.studyMode, entry?.studyMode, entry?.tryb_studiow)
  );
  const rawEntrySpecialization = entry?.specialization ?? entry?.specjalnosc;
  const rawSpecialization = firstNonEmpty(
    specialization,
    planScope.specialization,
    rawEntrySpecialization
  );
  const entrySpecialization = isGeneralSpecialization(rawSpecialization)
    ? ''
    : normalizeSpecializationValue(rawSpecialization);
  const requestedYear = normalizeAcademicYear(academicYear);

  const candidates = (Array.isArray(records) ? records : [])
    .flatMap((record) => {
      const recordYear = normalizeAcademicYear(record.rok_akademicki);
      if (recordYear && requestedYear && recordYear !== requestedYear) return [];

      const recordSemester = String(record.semestr_numer ?? '').trim().toUpperCase();
      const semesterIsExact = semesters.includes(recordSemester);
      if (recordSemester !== 'ALL' && !semesterIsExact) return [];

      const recordMode = normalizeStudyMode(record.tryb_studiow);
      if (entryMode !== 'all' && recordMode !== 'all' && recordMode !== entryMode) return [];

      const recordSpecialization = isGeneralSpecialization(record.specjalnosc)
        ? ''
        : normalizeSpecializationValue(record.specjalnosc);
      if (recordSpecialization && recordSpecialization !== entrySpecialization) return [];

      return [{
        record,
        semesterIsExact,
        specializationIsExact: recordSpecialization === entrySpecialization,
      }];
    })
    .sort((left, right) => (
      Number(right.semesterIsExact) - Number(left.semesterIsExact)
      || Number(right.specializationIsExact) - Number(left.specializationIsExact)
      || Number(Boolean(right.record.proposed?.availability))
        - Number(Boolean(left.record.proposed?.availability))
    ));

  return candidates[0]?.record.proposed?.availability
    || candidates[0]?.record.approved
    || {};
};

export const isScheduleEntryOutsideAvailability = (entry, availability) => {
  const segments = getScheduleAvailabilitySegments(availability);
  if (segments.length === 0) return false;

  const day = normalizeScheduleDay(entry?.day ?? entry?.day_of_week ?? entry?.dayOfWeek);
  const timeRange = String(entry?.time || `${entry?.start ?? entry?.startTime ?? entry?.sourceStart}-${entry?.end ?? entry?.endTime ?? ''}`)
    .split('-')
    .map((part) => getTimeMinutes(part.trim()));
  const [start, end] = timeRange;
  if (!day || start == null || end == null || end <= start) return false;

  return !segments.some((segment) => (
    segment.day === day && start >= segment.start && end <= segment.end
  ));
};
