const ICS_LINE_LIMIT = 75;
const DEFAULT_EVENT_MINUTES = 90;
const DEFAULT_WEEKS = 18;
const WARSAW_TIMEZONE_ID = 'Europe/Warsaw';

const DAY_INDEXES = {
  sunday: 0,
  niedziela: 0,
  monday: 1,
  poniedzialek: 1,
  poniedziałek: 1,
  tuesday: 2,
  wtorek: 2,
  wednesday: 3,
  sroda: 3,
  środa: 3,
  thursday: 4,
  czwartek: 4,
  friday: 5,
  piatek: 5,
  piątek: 5,
  saturday: 6,
  sobota: 6,
};

const pad = (value) => String(value).padStart(2, '0');

const normalizeDayKey = (value) => String(value || '')
  .trim()
  .toLocaleLowerCase('pl-PL')
  .replace(/ł/g, 'l')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

const escapeIcsText = (value) => String(value ?? '')
  .replace(/\\/g, '\\\\')
  .replace(/\r?\n/g, '\\n')
  .replace(/;/g, '\\;')
  .replace(/,/g, '\\,');

const foldIcsLine = (line) => {
  const byteLength = (value) => Buffer.byteLength(value, 'utf8');
  if (byteLength(line) <= ICS_LINE_LIMIT) return line;
  const chunks = [];
  let current = '';
  let limit = ICS_LINE_LIMIT;
  for (const character of line) {
    if (current && byteLength(current + character) > limit) {
      chunks.push(current);
      current = character;
      limit = ICS_LINE_LIMIT - 1;
    } else {
      current += character;
    }
  }
  if (current) chunks.push(current);
  return chunks.map((chunk, index) => (index === 0 ? chunk : ` ${chunk}`)).join('\r\n');
};

const parseTime = (value) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${pad(hours)}:${pad(minutes)}`;
};

const splitTimeRange = (entry) => {
  const rawTime = entry?.time ?? entry?.time_day;
  if (rawTime) {
    const [startRaw = '', endRaw = ''] = String(rawTime).split('-');
    const start = parseTime(startRaw);
    const end = parseTime(endRaw);
    if (start) return { start, end };
  }
  return {
    start: parseTime(entry?.start ?? entry?.start_time ?? entry?.startTime),
    end: parseTime(entry?.end ?? entry?.end_time ?? entry?.endTime),
  };
};

const parseIsoDate = (value) => {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(value || '').trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? null : date;
};

const addDays = (date, days) => new Date(date.getTime() + days * 24 * 60 * 60 * 1000);

const toIcsDateTime = (date, time) => (
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${time.replace(':', '')}00`
);

const toIcsUntil = (date) => (
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T215959Z`
);

const toIcsUtcDateTime = (date) => (
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T`
  + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
);

const minutesToTime = (minutes) => {
  const safe = Math.min(Math.max(0, minutes), 23 * 60 + 59);
  return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`;
};

const timeToMinutes = (time) => {
  const match = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

const getFirstOccurrence = (entry, today) => {
  const startDate = parseIsoDate(entry.startDate ?? entry.data_rozpoczecia);
  const baseDate = startDate || today;
  const dayIndex = DAY_INDEXES[entry.dayKey] ?? DAY_INDEXES[normalizeDayKey(
    entry.day ?? entry.day_of_week ?? entry.dzien
  )];
  if (dayIndex == null) return null;
  const shift = (dayIndex - baseDate.getUTCDay() + 7) % 7;
  return addDays(baseDate, shift);
};

const getDuration = (start, end) => {
  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  if (startMinutes == null) return DEFAULT_EVENT_MINUTES;
  if (endMinutes == null || endMinutes <= startMinutes) return DEFAULT_EVENT_MINUTES;
  return endMinutes - startMinutes;
};

const hashString = (value) => {
  let hash = 0;
  const text = String(value || '');
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
  }
  return Math.abs(hash).toString(36) || '0';
};

const normalizeEntryForIcs = (entry) => {
  const { start, end } = splitTimeRange(entry);
  if (!start) return null;
  const day = entry?.day ?? entry?.day_of_week ?? entry?.dzien ?? entry?.dzien_tygodnia;
  const dayKey = normalizeDayKey(day);
  if (!(dayKey in DAY_INDEXES)) return null;
  const roomRaw = entry?.room ?? entry?.sala_nazwa ?? entry?.sala;
  const room = roomRaw != null && String(roomRaw).trim() !== ''
    ? String(roomRaw).trim()
    : (entry?.sala_id != null && String(entry.sala_id).trim() !== '' ? `Sala ${entry.sala_id}` : '');
  const groupRaw = Array.isArray(entry?.group ?? entry?.grupa ?? entry?.grupa_nazwa)
    ? (entry.group ?? entry.grupa ?? entry.grupa_nazwa).filter(Boolean).join(', ')
    : (entry?.group ?? entry?.grupa ?? entry?.grupa_nazwa ?? '');
  return {
    name: String(entry?.name ?? entry?.przedmiot ?? entry?.subject ?? 'Zajęcia').trim(),
    type: String(entry?.type ?? entry?.typ ?? '').trim(),
    dayKey,
    dayLabel: day,
    start,
    end,
    room,
    group: String(groupRaw || '').trim(),
    lecturer: String(entry?.lecturer ?? entry?.prowadzacy ?? entry?.wykladowca ?? '').trim(),
    weekFrom: entry?.weekFrom ?? entry?.tydzien_od ?? null,
    weekTo: entry?.weekTo ?? entry?.tydzien_do ?? null,
    cycle: entry?.cycle ?? entry?.cykl_tygodniowy ?? '',
    startDate: entry?.startDate ?? entry?.data_rozpoczecia ?? '',
    endDate: entry?.endDate ?? entry?.data_zakonczenia ?? '',
    isDayOverrideCopy: Boolean(entry?.isDayOverrideCopy),
    overrideDate: entry?.overrideDate ?? '',
  };
};

const buildDescription = (entry) => {
  const parts = [];
  if (entry.type) parts.push(`Rodzaj: ${entry.type}`);
  if (entry.lecturer) parts.push(`Prowadzący: ${entry.lecturer}`);
  if (entry.group) parts.push(`Grupa: ${entry.group}`);
  if (entry.weekFrom != null || entry.weekTo != null) {
    parts.push(`Tydzień ${entry.weekFrom || 1}${entry.weekTo ? `–${entry.weekTo}` : '+'}`);
  }
  if (String(entry.cycle || '').toLowerCase() === 'co_2_tygodnie') parts.push('co 2 tygodnie');
  if (entry.isDayOverrideCopy && entry.overrideDate) {
    parts.push(`Zajęcia przeniesione z dnia ${entry.overrideDate}`);
  }
  return parts.join('\n');
};

const buildEventLines = (entry, index, calendarKey, now) => {
  const overrideDate = entry.isDayOverrideCopy ? parseIsoDate(entry.overrideDate) : null;
  const firstOccurrence = overrideDate || getFirstOccurrence(entry, now);
  if (!firstOccurrence) return [];
  const endDate = overrideDate ? null : parseIsoDate(entry.endDate);
  const lastOccurrence = endDate && endDate >= firstOccurrence ? endDate : null;
  const startMinutes = timeToMinutes(entry.start);
  const endMinutes = startMinutes + getDuration(entry.start, entry.end);
  const interval = String(entry.cycle || '').toLowerCase() === 'co_2_tygodnie' ? 2 : 1;
  const recurrenceRule = overrideDate
    ? null
    : (lastOccurrence
      ? `RRULE:FREQ=WEEKLY;INTERVAL=${interval};UNTIL=${toIcsUntil(lastOccurrence)}`
      : `RRULE:FREQ=WEEKLY;INTERVAL=${interval};COUNT=${DEFAULT_WEEKS}`);
  const summary = entry.type ? `${entry.name} (${entry.type})` : entry.name;
  const description = buildDescription(entry);
  const uidSource = `${calendarKey}|${entry.dayKey}|${entry.start}|${entry.name}|${entry.group}|${entry.lecturer}|${entry.overrideDate}|${index}`;

  const lines = [
    'BEGIN:VEVENT',
    `UID:${hashString(uidSource)}-${index}@plan-zajec`,
    `DTSTAMP:${toIcsUtcDateTime(now)}`,
    `DTSTART;TZID=${WARSAW_TIMEZONE_ID}:${toIcsDateTime(firstOccurrence, entry.start)}`,
    `DTEND;TZID=${WARSAW_TIMEZONE_ID}:${toIcsDateTime(firstOccurrence, minutesToTime(endMinutes))}`,
  ];
  if (recurrenceRule) lines.push(recurrenceRule);
  lines.push(`SUMMARY:${escapeIcsText(summary)}`);
  if (entry.room) {
    const location = /^sala\b/i.test(entry.room) ? entry.room : `Sala ${entry.room}`;
    lines.push(`LOCATION:${escapeIcsText(location)}`);
  }
  if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
  lines.push('END:VEVENT');
  return lines;
};

const buildVTimezoneLines = () => ([
  'BEGIN:VTIMEZONE',
  `TZID:${WARSAW_TIMEZONE_ID}`,
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
]);

const buildPlanIcs = (entries = [], { calendarName = 'Plan zajęć', now = new Date() } = {}) => {
  const normalized = (Array.isArray(entries) ? entries : [])
    .map(normalizeEntryForIcs)
    .filter(Boolean)
    .sort((left, right) => (
      DAY_INDEXES[left.dayKey] - DAY_INDEXES[right.dayKey]
      || left.start.localeCompare(right.start)
    ));
  if (normalized.length === 0) return '';

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plan zajec//Planista//PL',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    ...buildVTimezoneLines(),
  ];
  normalized.forEach((entry, index) => {
    lines.push(...buildEventLines(entry, index, calendarName, now));
  });
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
};

module.exports = { buildPlanIcs };
