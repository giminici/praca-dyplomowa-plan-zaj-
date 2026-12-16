import { normalizeScheduleDay } from './dayOverrides.js';

const getTimeMinutes = (value) => {
  const match = String(value || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

export const getAvailableSuggestionsForScheduleCell = ({
  day,
  startTime,
  rowSpan = 1,
  duration,
  suggestions = [],
}) => {
  const cellStart = getTimeMinutes(startTime);
  const slotDuration = Number(duration);
  if (cellStart == null || !Number.isFinite(slotDuration) || slotDuration <= 0) {
    return { highlighted: [], starts: [] };
  }
  const cellEnd = cellStart + Math.max(1, Number(rowSpan) || 1) * 15;
  const normalizedDay = normalizeScheduleDay(day);
  const matchingSuggestions = (Array.isArray(suggestions) ? suggestions : []).filter((suggestion) => {
    const suggestionStart = getTimeMinutes(suggestion.startTime);
    return normalizedDay != null
      && normalizedDay === normalizeScheduleDay(suggestion.day ?? suggestion.dayKey)
      && suggestionStart != null;
  });

  return {
    highlighted: matchingSuggestions.filter((suggestion) => {
      const suggestionStart = getTimeMinutes(suggestion.startTime);
      return suggestionStart < cellEnd && suggestionStart + slotDuration > cellStart;
    }),
    starts: matchingSuggestions.filter((suggestion) => {
      const suggestionStart = getTimeMinutes(suggestion.startTime);
      return suggestionStart >= cellStart && suggestionStart < cellEnd;
    }),
  };
};
