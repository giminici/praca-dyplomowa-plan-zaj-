const normalizeComment = (value) => String(value || '')
  .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLocaleLowerCase('pl-PL');

export const haveOverlappingScheduleOccurrences = (left, right) => {
  const dateValue = (value) => {
    if (!value) return null;
    const timestamp = Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const dateStarts = [dateValue(left.data_rozpoczecia), dateValue(right.data_rozpoczecia)];
  const dateEnds = [dateValue(left.data_zakonczenia), dateValue(right.data_zakonczenia)];
  if (Math.max(...dateStarts.map((value) => value ?? Number.NEGATIVE_INFINITY))
    > Math.min(...dateEnds.map((value) => value ?? Number.POSITIVE_INFINITY))) return false;

  const getWeekPattern = (item) => {
    const comment = normalizeComment(item.comment || item.komentarz);
    const start = Number(item.tydzien_od);
    const durationMatch = comment.match(/\b(\d+)\s*tyg(?!\s*co\b)/);
    return {
      start: Number.isInteger(start) && start > 0 ? start : 1,
      end: Number(item.tydzien_do) > 0
        ? Number(item.tydzien_do)
        : durationMatch && !/\bco\s*(?:2|dwa)\s*tyg/.test(comment)
          ? Number(durationMatch[1])
          : Number.POSITIVE_INFINITY,
      interval: item.cykl_tygodniowy === 'co_2_tygodnie' || /\bco\s*(?:2|dwa)\s*tyg/.test(comment) ? 2 : 1,
    };
  };
  const leftWeeks = getWeekPattern(left);
  const rightWeeks = getWeekPattern(right);
  const firstSharedWeek = Math.max(leftWeeks.start, rightWeeks.start);
  const lastSharedWeek = Math.min(leftWeeks.end, rightWeeks.end);
  if (firstSharedWeek > lastSharedWeek) return false;

  for (let week = firstSharedWeek; week <= Math.min(lastSharedWeek, firstSharedWeek + 1); week += 1) {
    if ((week - leftWeeks.start) % leftWeeks.interval === 0
      && (week - rightWeeks.start) % rightWeeks.interval === 0) return true;
  }
  return false;
};
