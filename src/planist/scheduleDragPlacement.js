const SLOT_MINUTES = 15;
const SLOT_HEIGHT = 32;

export const getScheduleDisplayEntryKey = (entry, cellKey, index) => (
  String(entry.planEntryId ?? `${cellKey}|${index}`)
);

export const getGrabbedTimeOffset = (pointerY, blockTop, durationMinutes) => {
  const maxSlotOffset = Math.max(0, Math.ceil((Number(durationMinutes) || SLOT_MINUTES) / SLOT_MINUTES) - 1);
  const slotOffset = Math.floor(Math.max(0, pointerY - blockTop) / SLOT_HEIGHT);
  return Math.min(slotOffset, maxSlotOffset) * SLOT_MINUTES;
};

export const getDropStartTime = (rowStartTime, dropSlotOffset = 0, grabOffsetMinutes = 0) => {
  const match = String(rowStartTime || '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;

  const slotOffset = Number(dropSlotOffset);
  const grabOffset = Number(grabOffsetMinutes);
  if (!Number.isFinite(slotOffset) || !Number.isFinite(grabOffset)) return null;

  const pointerMinutes = hours * 60 + minutes + Math.max(0, slotOffset) * SLOT_MINUTES;
  const startMinutes = pointerMinutes - Math.max(0, grabOffset);
  if (startMinutes < 0 || startMinutes >= 24 * 60) return null;

  return `${String(Math.floor(startMinutes / 60)).padStart(2, '0')}:${String(startMinutes % 60).padStart(2, '0')}`;
};

export const getDropPreviewPosition = (pointerSlotOffset, grabOffsetMinutes, durationMinutes) => ({
  offsetSlots: Math.floor(Number(pointerSlotOffset) || 0)
    - Math.floor(Math.max(0, Number(grabOffsetMinutes) || 0) / SLOT_MINUTES),
  slotCount: Math.max(1, Math.ceil((Number(durationMinutes) || SLOT_MINUTES) / SLOT_MINUTES)),
});

export const getDropLaneIndex = ({
  pointerX,
  cellLeft,
  cellWidth,
  laneCount,
  sourceLane,
  targetHasItems,
}) => {
  const lanes = Math.max(1, Number(laneCount) || 1);
  if (!targetHasItems) {
    const source = Number.isFinite(Number(sourceLane)) ? Number(sourceLane) : 0;
    return Math.min(lanes - 1, Math.max(0, source));
  }
  const width = Math.max(1, Number(cellWidth) || 1);
  const relativeX = Math.max(0, Math.min(width, Number(pointerX) - Number(cellLeft)));
  return Math.min(lanes - 1, Math.floor(relativeX / (width / lanes)));
};

const timeToMinutes = (value) => {
  const match = String(value || '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
};

export const isDropWithinSchedule = (startTime, durationMinutes) => {
  const start = timeToMinutes(startTime);
  const duration = Number(durationMinutes);
  return start != null
    && Number.isFinite(duration)
    && duration > 0
    && start >= 7 * 60
    && start + duration <= 21 * 60;
};

export const getDropLaneCount = (entries, startTime, durationMinutes, movingEntry) => {
  const start = timeToMinutes(startTime);
  const duration = Number(durationMinutes);
  if (start == null || !Number.isFinite(duration) || duration <= 0) return 1;
  const end = start + duration;
  const overlappingEntries = (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const sameEntry = movingEntry?.planEntryId != null && entry.planEntryId != null
      ? String(movingEntry.planEntryId) === String(entry.planEntryId)
      : String(movingEntry?.courseId ?? '') === String(entry.courseId ?? '')
        && String(movingEntry?.startTime ?? '') === String(entry.sourceStart ?? entry.start ?? '');
    if (sameEntry) return [];
    const entryStart = timeToMinutes(entry.sourceStart ?? entry.start);
    const entryDuration = Number(entry.duration);
    if (entryStart == null || !Number.isFinite(entryDuration) || entryDuration <= 0) return [];
    const entryEnd = entryStart + entryDuration;
    return Math.max(start, entryStart) < Math.min(end, entryEnd)
      ? [{
        start: entryStart,
        end: entryEnd,
        laneCapacity: Math.max(
          Number.isSafeInteger(Number(entry.laneCount)) ? Number(entry.laneCount) : 1,
          Number.isSafeInteger(Number(entry.lane)) && Number(entry.lane) >= 0
            ? Number(entry.lane) + 1
            : 1
        ),
      }]
      : [];
  });

  if (overlappingEntries.length === 0) return 1;
  const boundaries = [start, end, ...overlappingEntries.flatMap(({ start: itemStart, end: itemEnd }) => (
    [Math.max(start, itemStart), Math.min(end, itemEnd)]
  ))];
  const maximumConcurrent = Math.max(...boundaries.map((time) => (
    overlappingEntries.filter((entry) => entry.start <= time && entry.end > time).length
  )));
  const existingLaneCapacity = Math.max(...overlappingEntries.map((entry) => entry.laneCapacity));
  return Math.max(1, maximumConcurrent + 1, existingLaneCapacity);
};

export const getShiftedStartTime = (startTime, direction) => {
  const match = String(startTime || '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;

  const delta = direction === 'up' ? -SLOT_MINUTES : direction === 'down' ? SLOT_MINUTES : 0;
  if (delta === 0) return null;

  const currentMinutes = hours * 60 + minutes;
  if (delta < 0 && currentMinutes + delta < 0) return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  if (delta > 0 && currentMinutes + delta >= 24 * 60) return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  const shiftedMinutes = currentMinutes + delta;
  return `${String(Math.floor(shiftedMinutes / 60)).padStart(2, '0')}:${String(shiftedMinutes % 60).padStart(2, '0')}`;
};

export const getAdjacentBlockStartTime = ({
  targetStartMinutes,
  targetEndMinutes,
  durationMinutes,
  preferredStartMinutes,
  scheduleStartMinutes = 7 * 60,
  scheduleEndMinutes = 21 * 60,
}) => {
  const targetStart = Number(targetStartMinutes);
  const targetEnd = Number(targetEndMinutes);
  const duration = Number(durationMinutes);
  const preferredStart = Number(preferredStartMinutes);
  if (![targetStart, targetEnd, duration, preferredStart].every(Number.isFinite)
    || targetEnd <= targetStart
    || duration <= 0) {
    return null;
  }

  const preferredSide = preferredStart < targetStart ? 'before' : 'after';
  const candidates = preferredSide === 'before'
    ? [targetStart - duration, targetStart - duration - SLOT_MINUTES, targetEnd, targetEnd + SLOT_MINUTES]
    : [targetEnd, targetEnd + SLOT_MINUTES, targetStart - duration, targetStart - duration - SLOT_MINUTES];

  const validCandidate = candidates.find((minutes) => (
    minutes >= scheduleStartMinutes
    && minutes + duration <= scheduleEndMinutes
  ));
  if (validCandidate == null) return null;

  return `${String(Math.floor(validCandidate / 60)).padStart(2, '0')}:${String(validCandidate % 60).padStart(2, '0')}`;
};

export const getAdjacentBlockStartCandidates = ({
  targetStartMinutes,
  targetEndMinutes,
  durationMinutes,
  preferredStartMinutes,
  parallelStartMinutes,
  preferredPlacement,
  scheduleStartMinutes = 7 * 60,
  scheduleEndMinutes = 21 * 60,
}) => {
  const targetStart = Number(targetStartMinutes);
  const targetEnd = Number(targetEndMinutes);
  const duration = Number(durationMinutes);
  const preferredStart = Number(preferredStartMinutes);
  const parallelStart = Number(parallelStartMinutes);
  if (![targetStart, targetEnd, duration, preferredStart].every(Number.isFinite)
    || targetEnd <= targetStart
    || duration <= 0) {
    return [];
  }

  const preferredSide = preferredPlacement === 'before' || preferredPlacement === 'after'
    ? preferredPlacement
    : preferredStart < targetStart ? 'before' : 'after';
  const parallelCandidates = [
    ...(Number.isFinite(parallelStart)
      && parallelStart < targetEnd
      && parallelStart + duration > targetStart
      ? [parallelStart]
      : []),
    targetStart,
  ];
  const candidates = preferredPlacement === 'parallel'
    ? [...parallelCandidates, targetEnd, targetStart - duration]
    : preferredSide === 'before'
      ? [targetStart - duration, targetEnd, ...parallelCandidates]
      : [targetEnd, targetStart - duration, ...parallelCandidates];

  return [...new Set(candidates)]
    .filter((minutes) => (
      minutes >= scheduleStartMinutes
      && minutes + duration <= scheduleEndMinutes
    ))
    .map((minutes) => (
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    ));
};

export const getAdjacentPlacementPreference = (
  positionRatio,
  {
    targetStartMinutes,
    targetEndMinutes,
    movingStartMinutes,
    durationMinutes,
  } = {}
) => {
  const targetStart = Number(targetStartMinutes);
  const targetEnd = Number(targetEndMinutes);
  const movingStart = Number(movingStartMinutes);
  const duration = Number(durationMinutes);
  if ([targetStart, targetEnd, movingStart, duration].every(Number.isFinite)
    && duration > 0
    && Math.max(targetStart, movingStart) < Math.min(targetEnd, movingStart + duration)) {
    return 'parallel';
  }

  const ratio = Number(positionRatio);
  if (!Number.isFinite(ratio)) return 'parallel';
  if (ratio < 1 / 3) return 'before';
  if (ratio > 2 / 3) return 'after';
  return 'parallel';
};
