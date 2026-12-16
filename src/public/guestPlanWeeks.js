const WEEK_START_UTC = Date.UTC(2026, 9, 5);
const MILLISECONDS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const WINTER_SEMESTER_END_UTC = Date.UTC(2027, 1, 3);
const SUMMER_SEMESTER_START_UTC = Date.UTC(2027, 2, 1);

const dayOffsets = new Map([
  ['poniedzialek', 0],
  ['wtorek', 1],
  ['sroda', 2],
  ['czwartek', 3],
  ['piatek', 4],
  ['sobota', 5],
  ['niedziela', 6],
]);

const normalizeComment = (value) => String(value || '')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLocaleLowerCase('pl-PL');

export const isPlanEntryInWeek = (entry, weekNumber) => {
  const week = Number(weekNumber);
  if (!Number.isInteger(week) || week < 1 || week > 52) return false;

  const comment = normalizeComment(entry?.comment || entry?.komentarz);
  const start = Number(entry?.tydzien_od);
  const startWeek = Number.isInteger(start) && start > 0 ? start : 1;
  const durationMatch = comment.match(/\b(\d+)\s*tyg(?!\s*co\b)/);
  const commentEndWeek = durationMatch && !/\bco\s*(?:2|dwa)\s*tyg/.test(comment)
    ? startWeek + Number(durationMatch[1]) - 1
    : Number.POSITIVE_INFINITY;
  const explicitEnd = Number(entry?.tydzien_do);
  const endWeek = Number.isInteger(explicitEnd) && explicitEnd > 0
    ? Math.min(explicitEnd, commentEndWeek)
    : commentEndWeek;

  if (week < startWeek || week > endWeek) return false;
  const isBiweekly = entry?.cykl_tygodniowy === 'co_2_tygodnie'
    || /\bco\s*(?:2|dwa)\s*tyg/.test(comment);
  return !isBiweekly || (week - startWeek) % 2 === 0;
};

const normalizeEntryDay = (value) => String(value || '')
  .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLocaleLowerCase('pl-PL');

const entryDayOffsets = new Map([
  ['poniedzialek', 1],
  ['wtorek', 2],
  ['sroda', 3],
  ['czwartek', 4],
  ['piatek', 5],
  ['sobota', 6],
  ['niedziela', 0],
]);

export const isPlanEntryInSessionRange = (entry, session, semester) => {
  const startDate = String(session?.startDate || '');
  const endDate = String(session?.endDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || endDate < startDate) {
    return false;
  }

  const dayOffset = entryDayOffsets.get(normalizeEntryDay(entry?.day || entry?.day_of_week));
  if (dayOffset == null) return false;

  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const startTimestamp = Date.UTC(startYear, startMonth - 1, startDay);
  const endTimestamp = Date.UTC(endYear, endMonth - 1, endDay);
  if (
    new Date(startTimestamp).toISOString().slice(0, 10) !== startDate
    || new Date(endTimestamp).toISOString().slice(0, 10) !== endDate
  ) {
    return false;
  }

  const firstDayOffset = (dayOffset - new Date(startTimestamp).getUTCDay() + 7) % 7;
  for (
    let classDate = startTimestamp + firstDayOffset * MILLISECONDS_PER_DAY;
    classDate <= endTimestamp;
    classDate += 7 * MILLISECONDS_PER_DAY
  ) {
    const date = new Date(classDate + 12 * 60 * 60 * 1000);
    const weekNumber = getPlanWeekNumber(date);
    if (
      isPlanEntryInWeek(entry, weekNumber)
      && isPlanEntryInAcademicPeriod(entry, semester, weekNumber)
      && !isPlanEntryOnPublicHoliday(entry, weekNumber)
    ) {
      return true;
    }
  }
  return false;
};

export const getPlanWeekNumber = (date) => {
  const timestamp = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  if (timestamp < WEEK_START_UTC) return 1;
  return Math.min(52, Math.floor((timestamp - WEEK_START_UTC) / MILLISECONDS_PER_WEEK) + 1);
};

export const getPlanWeekDateRange = (weekNumber) => {
  const week = Number(weekNumber);
  if (!Number.isInteger(week) || week < 1 || week > 52) return null;
  const start = new Date(WEEK_START_UTC + (week - 1) * MILLISECONDS_PER_WEEK);
  const end = new Date(start.getTime() + 6 * 24 * 60 * 60 * 1000);
  const formatDate = (date) => (
    `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}.${date.getUTCFullYear()}`
  );
  return `${formatDate(start)}–${formatDate(end)}`;
};

const formatDateKey = (timestamp) => new Date(timestamp).toISOString().slice(0, 10);

const getEasterSunday = (year) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day);
};

export const getPolishPublicHolidays = (year) => {
  const fixedDates = [
    [1, 1],
    [1, 6],
    [5, 1],
    [5, 3],
    [8, 15],
    [11, 1],
    [11, 11],
    [12, 24],
    [12, 25],
    [12, 26],
  ];
  const holidays = new Set(
    fixedDates.map(([month, day]) => formatDateKey(Date.UTC(year, month - 1, day)))
  );
  const easterSunday = getEasterSunday(year);
  [1, 49, 60].forEach((offset) => {
    holidays.add(formatDateKey(easterSunday + offset * MILLISECONDS_PER_DAY));
  });
  return holidays;
};

export const isPlanEntryOnPublicHoliday = (entry, weekNumber) => {
  const week = Number(weekNumber);
  const day = String(entry?.day || entry?.day_of_week || '')
    .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLocaleLowerCase('pl-PL');
  const dayOffset = dayOffsets.get(day);
  if (!Number.isInteger(week) || week < 1 || week > 52 || dayOffset == null) return false;

  const date = new Date(WEEK_START_UTC + (week - 1) * MILLISECONDS_PER_WEEK + dayOffset * MILLISECONDS_PER_DAY);
  return getPolishPublicHolidays(date.getUTCFullYear()).has(formatDateKey(date.getTime()));
};

export const isPlanEntryInAcademicPeriod = (entry, semester, weekNumber) => {
  const week = Number(weekNumber);
  const day = String(entry?.day || entry?.day_of_week || '')
    .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLocaleLowerCase('pl-PL');
  const dayOffset = dayOffsets.get(day);
  if (!Number.isInteger(week) || week < 1 || week > 52 || dayOffset == null) return false;

  const semesterNumbers = String(semester || '')
    .split(/[|,/\s]+/)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
  if (semesterNumbers.length === 0) return true;

  const classDate = WEEK_START_UTC + (week - 1) * MILLISECONDS_PER_WEEK + dayOffset * MILLISECONDS_PER_DAY;
  const isWinterSemester = semesterNumbers.some((value) => value % 2 === 1);
  const isSummerSemester = semesterNumbers.some((value) => value % 2 === 0);

  if (isWinterSemester && classDate > WINTER_SEMESTER_END_UTC) return false;
  if (isSummerSemester && classDate < SUMMER_SEMESTER_START_UTC) return false;
  return true;
};
