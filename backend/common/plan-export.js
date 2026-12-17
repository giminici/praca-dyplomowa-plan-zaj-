// Eksport planu do CSV i iCalendar (.ics) oraz pomocnicze parsowanie czasu.
// Moduł jest niezależny od bazy danych, dzięki czemu można go testować jednostkowo.

const normalizeDayName = (value) => String(value || '')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLowerCase();

const DAY_INDEX = {
  niedziela: 0,
  poniedzialek: 1,
  wtorek: 2,
  sroda: 3,
  czwartek: 4,
  piatek: 5,
  sobota: 6,
};

const parseTimeToMinutes = (value) => {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

const formatMinutes = (minutes) => {
  if (!Number.isFinite(minutes)) return '';
  const safe = ((Math.round(minutes) % (24 * 60)) + 24 * 60) % (24 * 60);
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
};

const escapeCsvValue = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/[";\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
};

const buildPlanCsv = (rows = []) => {
  const header = [
    'Dzień',
    'Od',
    'Do',
    'Przedmiot',
    'Typ',
    'Wykładowca',
    'Sala',
    'Grupa',
  ];
  const lines = [header.join(';')];
  for (const row of rows) {
    const start = formatMinutes(parseTimeToMinutes(row.start_time) ?? 0);
    const end = formatMinutes(parseTimeToMinutes(row.end_time) ?? 0);
    lines.push([
      row.day_of_week || '',
      start,
      end,
      row.przedmiot || row.name || '',
      row.typ || row.type || '',
      row.wykladowca || row.lecturer || '',
      row.sala || row.room || row.sala_id || '',
      row.grupa_nazwa || row.group || '',
    ].map(escapeCsvValue).join(';'));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
};

const escapeIcsText = (value) => String(value ?? '')
  .replace(/\\/g, '\\\\')
  .replace(/\r?\n/g, '\\n')
  .replace(/,/g, '\\,')
  .replace(/;/g, '\\;');

// Zawijanie długich linii zgodnie z RFC 5545 (max 75 oktetów).
const foldIcsLine = (line) => {
  if (line.length <= 75) return line;
  const parts = [];
  let current = '';
  for (const char of line) {
    if ((current + char).length > 74) {
      parts.push(current);
      current = char;
    } else {
      current += char;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
};

const getNextWeekdayDate = (dayName, baseDate = new Date()) => {
  const targetIndex = DAY_INDEX[normalizeDayName(dayName)];
  if (targetIndex === undefined) return null;
  const result = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate()));
  const currentIndex = result.getUTCDay();
  const delta = (targetIndex - currentIndex + 7) % 7;
  result.setUTCDate(result.getUTCDate() + delta);
  return result;
};

const formatIcsDateTime = (date, minutes) => {
  if (!date) return '';
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}T${formatMinutes(minutes).replace(':', '')}00`;
};

const buildPlanIcs = (rows = [], options = {}) => {
  const baseDate = options.baseDate instanceof Date ? options.baseDate : new Date();
  const calendarName = options.calendarName || 'Plan zajęć';
  const stamp = `${baseDate.getUTCFullYear()}${String(baseDate.getUTCMonth() + 1).padStart(2, '0')}${String(baseDate.getUTCDate()).padStart(2, '0')}T000000Z`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Planer zajec//PL',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
  ];

  rows.forEach((row, index) => {
    const startMinutes = parseTimeToMinutes(row.start_time);
    const endMinutes = parseTimeToMinutes(row.end_time);
    const eventDate = getNextWeekdayDate(row.day_of_week, baseDate);
    if (startMinutes == null || endMinutes == null || endMinutes <= startMinutes || !eventDate) return;

    const summaryParts = [row.przedmiot || row.name || 'Zajęcia'];
    if (row.typ || row.type) summaryParts.push(`(${row.typ || row.type})`);
    const location = [row.sala || row.room, row.budynek].filter(Boolean).join(', ');
    const description = [
      row.wykladowca || row.lecturer ? `Wykładowca: ${row.wykladowca || row.lecturer}` : null,
      row.grupa_nazwa || row.group ? `Grupa: ${row.grupa_nazwa || row.group}` : null,
    ].filter(Boolean).join('\n');

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:plan-${row.plan_id || 'x'}-${row.zajecia_id || index}-${index}@planer-zajec`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${formatIcsDateTime(eventDate, startMinutes)}`);
    lines.push(`DTEND:${formatIcsDateTime(eventDate, endMinutes)}`);
    lines.push('RRULE:FREQ=WEEKLY;COUNT=16');
    lines.push(`SUMMARY:${escapeIcsText(summaryParts.join(' '))}`);
    if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
    if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    lines.push('END:VEVENT');
  });

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
};

module.exports = {
  parseTimeToMinutes,
  formatMinutes,
  escapeCsvValue,
  buildPlanCsv,
  escapeIcsText,
  foldIcsLine,
  getNextWeekdayDate,
  buildPlanIcs,
};
