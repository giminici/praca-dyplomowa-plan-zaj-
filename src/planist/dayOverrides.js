const dayNames = {
  monday: 'Poniedziałek',
  tuesday: 'Wtorek',
  wednesday: 'Środa',
  thursday: 'Czwartek',
  friday: 'Piątek',
  saturday: 'Sobota',
  sunday: 'Niedziela',
};

const normalizeDay = (value) => String(value || '')
  .trim()
  .toLocaleLowerCase('pl-PL')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .replace(/ł/g, 'l');

const dayKeysByName = new Map(
  Object.entries(dayNames).flatMap(([key, label]) => [
    [normalizeDay(key), key],
    [normalizeDay(label), key],
  ])
);

const polishDayAliases = new Map([
  ['poniedzialek', 'monday'],
  ['wtorek', 'tuesday'],
  ['sroda', 'wednesday'],
  ['czwartek', 'thursday'],
  ['piatek', 'friday'],
  ['sobota', 'saturday'],
  ['niedziela', 'sunday'],
]);

export const normalizeScheduleDay = (value) => {
  const normalized = normalizeDay(value);
  if (dayKeysByName.has(normalized)) return dayKeysByName.get(normalized);
  const compact = normalized.replace(/[^a-z]/g, '');
  if (dayKeysByName.has(compact)) return dayKeysByName.get(compact);
  for (const [alias, day] of polishDayAliases) {
    if (compact === alias || compact.includes(alias)) return day;
  }
  return null;
};

export const normalizeOverrideDate = (value) => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
  }

  const input = String(value || '').trim();
  const dateMatch = input.match(/^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/);
  if (dateMatch) {
    const [year, month, day] = dateMatch[1].split('-').map(Number);
    const dateValue = new Date(Date.UTC(year, month - 1, day));
    return dateValue.toISOString().slice(0, 10) === dateMatch[1] ? dateMatch[1] : null;
  }

  const parsedDate = new Date(input);
  if (Number.isNaN(parsedDate.getTime())) return null;
  return `${parsedDate.getFullYear()}-${String(parsedDate.getMonth() + 1).padStart(2, '0')}-${String(parsedDate.getDate()).padStart(2, '0')}`;
};

export const getOverrideTargetDay = (date) => {
  const normalizedDate = normalizeOverrideDate(date);
  if (!normalizedDate) return null;
  const [year, month, day] = normalizedDate.split('-').map(Number);
  const dateValue = new Date(Date.UTC(year, month - 1, day));
  return ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][dateValue.getUTCDay()];
};

export const copyScheduleEntriesForOverride = (entries, override) => {
  const sourceDay = normalizeScheduleDay(override?.sourceDay);
  const targetDayKey = getOverrideTargetDay(override?.date);
  if (!sourceDay || !targetDayKey || sourceDay === targetDayKey || !Array.isArray(entries)) return [];

  return entries
    .filter((entry) => [entry.day, entry.day_of_week, entry.dayOfWeek]
      .some((day) => normalizeScheduleDay(day) === sourceDay))
    .map((entry, index) => {
      const sourceTime = entry.time || entry.czas;
      const startTime = entry.startTime || entry.start_time || entry.time_day;
      const endTime = entry.endTime || entry.end_time || entry.end_time_day;
      const time = sourceTime || (startTime && endTime ? `${startTime} - ${endTime}` : '');
      return {
        ...entry,
        ...(time ? { time } : {}),
        day: dayNames[targetDayKey],
        isDayOverrideCopy: true,
        overrideDate: normalizeOverrideDate(override.date),
        overrideSourceDay: dayNames[sourceDay],
        overrideCopyId: `${entry.courseId ?? entry.sourceId ?? entry.id ?? index}:${normalizeOverrideDate(override.date)}`,
      };
    });
};

export const formatOverrideDate = (date) => {
  const normalizedDate = normalizeOverrideDate(date);
  if (!normalizedDate) return String(date || '');
  const [year, month, day] = normalizedDate.split('-');
  return `${day}.${month}.${year}`;
};

export const getOverrideTargetDayLabel = (date) => {
  const day = getOverrideTargetDay(date);
  return day ? dayNames[day] : '';
};

export const scheduleDayNames = dayNames;
