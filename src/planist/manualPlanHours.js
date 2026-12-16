import { getPolishPublicHolidays, isPlanEntryInWeek } from '../public/guestPlanWeeks.js';

const SEMESTER_START_UTC = Date.UTC(2026, 9, 5);
const WINTER_SEMESTER_END_UTC = Date.UTC(2027, 1, 3);
const WINTER_BREAK_START_UTC = Date.UTC(2026, 11, 24);
const WINTER_BREAK_END_UTC = Date.UTC(2027, 0, 6);
const STANDARD_SEMESTER_WEEKS = 15;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const MILLISECONDS_PER_WEEK = 7 * MILLISECONDS_PER_DAY;

const dayOffsets = new Map([
  ['poniedzialek', 0],
  ['wtorek', 1],
  ['sroda', 2],
  ['czwartek', 3],
  ['piatek', 4],
  ['sobota', 5],
  ['niedziela', 6],
]);

const normalizeDay = (value) => String(value || '')
  .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLocaleLowerCase('pl-PL');

const getDateTimestamp = (value) => {
  if (!value) return null;
  const timestamp = Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(timestamp) ? timestamp : null;
};

const getEntryDurationMinutes = (entry) => {
  const [start, end] = String(entry?.time || `${entry?.startTime || entry?.start || ''} - ${entry?.endTime || entry?.end || ''}`)
    .split('-')
    .map((part) => part.trim());
  const toMinutes = (value) => {
    if (!/^\d{2}:\d{2}$/.test(value || '')) return null;
    const [hours, minutes] = value.split(':').map(Number);
    return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
  };
  const startMinutes = toMinutes(start);
  const endMinutes = toMinutes(end);
  if (startMinutes != null && endMinutes != null && endMinutes > startMinutes) {
    return endMinutes - startMinutes;
  }
  const durationValue = entry?.duration ?? entry?.classDuration;
  const durationText = String(durationValue ?? '');
  const durationMatch = durationText.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (durationMatch) {
    return Number(durationMatch[1]) * 60 + Number(durationMatch[2]);
  }
  const duration = Number(durationValue);
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
};

const getGroupCount = (item, isLecture, fallbackCount = 1) => {
  if (isLecture) return 1;
  const groups = item?.groups ?? item?.group;
  if (Array.isArray(groups)) {
    const uniqueGroups = new Set(groups.map((group) => String(group ?? '').trim()).filter(Boolean));
    return uniqueGroups.size > 0 ? uniqueGroups.size : fallbackCount;
  }
  if (groups != null && String(groups).trim() !== '') {
    return Math.max(1, new Set(String(groups).split(/[;,]/).map((group) => group.trim()).filter(Boolean)).size);
  }
  return fallbackCount;
};

const isLectureType = (value) => {
  const normalizedType = String(value || '')
    .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLocaleLowerCase('pl-PL');
  return normalizedType.includes('wyklad') || normalizedType.includes('lecture');
};

const countWinterOccurrences = (entry, dayOffsets) => {
  const entryStart = getDateTimestamp(entry.data_rozpoczecia);
  const entryEnd = getDateTimestamp(entry.data_zakonczenia);
  const holidaysByYear = new Map();
  const occurrenceWeeks = new Set();

  for (let date = SEMESTER_START_UTC; date <= WINTER_SEMESTER_END_UTC; date += MILLISECONDS_PER_DAY) {
    const dateValue = new Date(date);
    const dayOffset = (dateValue.getUTCDay() + 6) % 7;
    if (!dayOffsets.has(dayOffset)) continue;
    if (date >= WINTER_BREAK_START_UTC && date <= WINTER_BREAK_END_UTC) continue;
    if ((entryStart != null && date < entryStart) || (entryEnd != null && date > entryEnd)) continue;

    const week = Math.floor((date - SEMESTER_START_UTC) / MILLISECONDS_PER_WEEK) + 1;
    if (!isPlanEntryInWeek(entry, week)) continue;

    const year = dateValue.getUTCFullYear();
    if (!holidaysByYear.has(year)) holidaysByYear.set(year, getPolishPublicHolidays(year));
    if (holidaysByYear.get(year).has(dateValue.toISOString().slice(0, 10))) continue;
    occurrenceWeeks.add(week);
  }

  return occurrenceWeeks.size;
};

const getEntryDayOffsets = (entries) => {
  const offsets = new Set();
  entries.forEach((entry) => {
    const dayOffset = dayOffsets.get(normalizeDay(entry.day || entry.day_of_week));
    if (dayOffset != null) offsets.add(dayOffset);
  });
  return offsets;
};

const getAllowedDayOffsets = (allowedDays) => {
  const days = Array.isArray(allowedDays)
    ? allowedDays
    : String(allowedDays || '').split(/[;,|]/);
  return new Set(days.map((day) => dayOffsets.get(normalizeDay(day))).filter((day) => day != null));
};

export const calculateManualPlanHours = ({ courses = [], entries = [], semester = '' }) => {
  const semesters = String(semester).split(/[|,/\s]+/).map(Number).filter(Number.isInteger);
  const isWinter = semesters.some((value) => value > 0 && value % 2 === 1);
  if (!isWinter) return null;

  const entriesByCourseId = new Map();
  entries.forEach((entry) => {
    const courseId = entry?.sourceId ?? entry?.courseId ?? entry?.id ?? entry?.zajecia_id;
    if (courseId == null) return;
    const courseEntries = entriesByCourseId.get(String(courseId)) || [];
    courseEntries.push(entry);
    entriesByCourseId.set(String(courseId), courseEntries);
  });

  const coursesWithHours = courses.flatMap((course) => {
    const courseId = course?.courseId ?? course?.sourceId ?? course?.id ?? course?.zajecia_id;
    if (courseId == null) return [];
    const courseEntries = entriesByCourseId.get(String(courseId)) || [];
    const isLecture = isLectureType(course.type || course.typ);
    const groupCount = getGroupCount(course, isLecture);
    const durationMinutes = courseEntries
      .reduce((total, entry) => {
        const entryDayOffsets = getEntryDayOffsets([entry]);
        if (entryDayOffsets.size === 0) return total;
        const occurrenceCount = Math.min(
          STANDARD_SEMESTER_WEEKS,
          countWinterOccurrences(entry, entryDayOffsets),
        );
        const entryGroupCount = getGroupCount(entry, isLecture, groupCount);
        return total + getEntryDurationMinutes(entry) * occurrenceCount * entryGroupCount / 45;
      }, 0);

    const plannedHours = Math.round(durationMinutes * 100) / 100;
    const durationFromCatalog = Number(course.duration)
      || getEntryDurationMinutes({ duration: course.classDuration || course.czas });
    const requiredDayOffsets = getEntryDayOffsets(courseEntries);
    const allowedDayOffsets = getAllowedDayOffsets(course.allowedDays || course.dozwolone_dni);
    const expectedDayOffsets = requiredDayOffsets.size > 0
      ? requiredDayOffsets
      : allowedDayOffsets.size > 0
        ? allowedDayOffsets
        : new Set([0, 1, 2, 3, 4]);
    const requiredOccurrences = Math.min(
      STANDARD_SEMESTER_WEEKS,
      countWinterOccurrences(course, expectedDayOffsets),
    );
    const requiredHours = Math.round(durationFromCatalog * requiredOccurrences * groupCount / 45 * 100) / 100;
    return [{
      courseId: String(courseId),
      subjectId: String(course?.subjectId ?? course?.subject_id ?? courseId),
      name: course.name || 'Zajęcia',
      type: course.type || '',
      requiredHours,
      groupCount,
      isLecture,
      plannedHours,
      scheduledHours: plannedHours,
    }];
  });

  const subjectsById = new Map();
  coursesWithHours.forEach((course) => {
    if (!subjectsById.has(course.subjectId)) {
      subjectsById.set(course.subjectId, {
        subjectId: course.subjectId,
        name: course.name,
        requiredHours: 0,
        lectureHours: 0,
        otherHours: 0,
        actualScheduledHours: 0,
        plannedLectureHours: 0,
        plannedOtherHours: 0,
      });
    }
    const subject = subjectsById.get(course.subjectId);
    subject.requiredHours += course.requiredHours;
    subject.actualScheduledHours += course.plannedHours;
    if (isLectureType(course.type)) {
      subject.lectureHours += course.requiredHours;
      subject.plannedLectureHours += course.plannedHours;
    } else {
      subject.otherHours += course.requiredHours;
      subject.plannedOtherHours += course.plannedHours;
    }
  });

  const subjects = [...subjectsById.values()].map((subject) => {
    const actualScheduledHours = Math.round(subject.actualScheduledHours * 100) / 100;
    const lectureHours = Math.round(subject.lectureHours * 100) / 100;
    const otherHours = Math.round(subject.otherHours * 100) / 100;
    const requiredHours = Math.round(subject.requiredHours * 100) / 100;
    return {
      ...subject,
      lectureHours,
      otherHours,
      requiredHours,
      plannedLectureHours: Math.round(subject.plannedLectureHours * 100) / 100,
      plannedOtherHours: Math.round(subject.plannedOtherHours * 100) / 100,
      actualScheduledHours,
      scheduledHours: Math.min(actualScheduledHours, requiredHours),
    };
  });
  const subjectsWithRequirements = subjects.filter((subject) => subject.requiredHours > 0);
  const requiredHours = subjectsWithRequirements.reduce((total, subject) => total + subject.requiredHours, 0);
  const scheduledHours = subjectsWithRequirements.reduce((total, subject) => total + subject.scheduledHours, 0);
  const actualScheduledHours = subjects.reduce((total, subject) => total + subject.actualScheduledHours, 0);
  return {
    courses: coursesWithHours,
    subjects,
    requiredHours,
    scheduledHours: Math.round(scheduledHours * 100) / 100,
    actualScheduledHours: Math.round(actualScheduledHours * 100) / 100,
    missingRequirementCount: subjects.length - subjectsWithRequirements.length,
    fulfilledPercent: requiredHours > 0
      ? Math.min(100, Math.round((scheduledHours / requiredHours) * 100))
      : null,
  };
};
