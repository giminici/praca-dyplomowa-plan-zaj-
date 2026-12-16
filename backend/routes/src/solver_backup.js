
import { CpModel, CpSolver, LinearExpr } from 'or-tools-wasm/cp-sat';

const getPreferredTimeRangePenalty = (startMinutes, preferredTimeRange) => {
  if (!preferredTimeRange) return 0;
  return Math.max(
    preferredTimeRange.start - startMinutes,
    0,
    startMinutes - preferredTimeRange.end
  );
};

/**
 * Buduje i rozwiązuje model CP-SAT dla problemu planowania zajęć.
 * @param {import('./types.js').SchedulerInput} input - dane wejściowe
 * @returns {Promise<import('./types.js').SchedulerOutput>}
 */
export async function buildAndSolve(input) {
  const {
    zajecia,
    slots,
    rooms,
    availability = {},
    preferences = {},
    adjacencyPairs = [],
    occurrencePairs,
    groupingPairs = [],
    externalConflicts = [],
    minimumBreakPairs = [],
    solutionHint = [],
    softConstraints = {},
    maxTimeSeconds = 50.0,
  } = input;

  const numZajecia = zajecia.length;
  const numSlots = slots.length;
  const numRooms = rooms.length;
  const timeLimitSeconds = Math.min(Math.max(Number(maxTimeSeconds) || 50, 1), 50);

  // Mapy pomocnicze: ID -> indeks
  const zajeciaIdx = new Map(zajecia.map((z, i) => [z.id, i]));
  const slotIdx = new Map(slots.map((s, i) => [s.id, i]));
  const roomIdx = new Map(rooms.map((r, i) => [r.id, i]));
  const occurrencesOverlapCache = new Map();
  const occurrencePairSet = Array.isArray(occurrencePairs)
    ? new Set(occurrencePairs.map(({ firstId, secondId }) => [firstId, secondId].sort().join('|')))
    : null;
  const getDateOnlyTimestamp = (value) => {
    if (!value) return null;
    let dateKey;
    if (value instanceof Date) {
      if (!Number.isFinite(value.getTime())) return null;
      const year = value.getFullYear();
      const month = String(value.getMonth() + 1).padStart(2, '0');
      const day = String(value.getDate()).padStart(2, '0');
      dateKey = `${year}-${month}-${day}`;
    } else {
      const raw = String(value).trim();
      const isoDate = raw.match(/^(\d{4}-\d{2}-\d{2})/);
      if (isoDate) {
        dateKey = isoDate[1];
      } else {
        const parsed = new Date(raw);
        if (!Number.isFinite(parsed.getTime())) return null;
        const year = parsed.getFullYear();
        const month = String(parsed.getMonth() + 1).padStart(2, '0');
        const day = String(parsed.getDate()).padStart(2, '0');
        dateKey = `${year}-${month}-${day}`;
      }
    }
    const timestamp = Date.parse(`${dateKey}T00:00:00Z`);
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const occurrencesOverlap = (firstId, secondId) => {
    const pairKey = [firstId, secondId].sort().join('|');
    if (occurrencePairSet != null) return occurrencePairSet.has(pairKey);
    if (occurrencesOverlapCache.has(pairKey)) return occurrencesOverlapCache.get(pairKey);

    const first = zajecia[zajeciaIdx.get(firstId)];
    const second = zajecia[zajeciaIdx.get(secondId)];
    const firstDateStart = getDateOnlyTimestamp(first?.data_rozpoczecia);
    const firstDateEnd = getDateOnlyTimestamp(first?.data_zakonczenia);
    const secondDateStart = getDateOnlyTimestamp(second?.data_rozpoczecia);
    const secondDateEnd = getDateOnlyTimestamp(second?.data_zakonczenia);
    let overlaps = Math.max(firstDateStart ?? Number.NEGATIVE_INFINITY, secondDateStart ?? Number.NEGATIVE_INFINITY)
      <= Math.min(firstDateEnd ?? Number.POSITIVE_INFINITY, secondDateEnd ?? Number.POSITIVE_INFINITY);

    const getWeekPattern = (item) => {
      const start = Number(item?.tydzien_od);
      const end = Number(item?.tydzien_do);
      return {
        start: Number.isInteger(start) && start > 0 ? start : 1,
        end: Number.isInteger(end) && end > 0 ? end : Number.POSITIVE_INFINITY,
        interval: item?.cykl_tygodniowy === 'co_2_tygodnie' ? 2 : 1,
      };
    };
    const firstWeeks = getWeekPattern(first);
    const secondWeeks = getWeekPattern(second);
    const firstSharedWeek = Math.max(firstWeeks.start, secondWeeks.start);
    const lastSharedWeek = Math.min(firstWeeks.end, secondWeeks.end);
    if (firstSharedWeek > lastSharedWeek) {
      overlaps = false;
    } else {
      const checkThrough = Math.min(lastSharedWeek, firstSharedWeek + 1);
      let sharedWeekExists = false;
      for (let week = firstSharedWeek; week <= checkThrough; week += 1) {
        if ((week - firstWeeks.start) % firstWeeks.interval === 0
          && (week - secondWeeks.start) % secondWeeks.interval === 0) {
          sharedWeekExists = true;
          break;
        }
      }
      overlaps = overlaps && sharedWeekExists;
    }

    occurrencesOverlapCache.set(pairKey, overlaps);
    return overlaps;
  };

  // 1. Inicjalizacja modelu
  const model = new CpModel();

  const slotMinutes = slots.map((slot) => {
    const [hours, minutes] = slot.startTime.split(':').map(Number);
    return hours * 60 + minutes;
  });
  const slotEndMinutes = slots.map((slot) => {
    const [hours, minutes] = slot.endTime.split(':').map(Number);
    return hours * 60 + minutes;
  });
  const slotIndexesByDay = new Map();
  const slotPositionByIndex = new Map();
  slots.forEach((slot, index) => {
    if (!slotIndexesByDay.has(slot.dayOfWeek)) slotIndexesByDay.set(slot.dayOfWeek, []);
    const dayIndexes = slotIndexesByDay.get(slot.dayOfWeek);
    dayIndexes.push(index);
  });
  for (const dayIndexes of slotIndexesByDay.values()) {
    dayIndexes.sort((left, right) => slotMinutes[left] - slotMinutes[right]);
    dayIndexes.forEach((slotIndex, position) => slotPositionByIndex.set(slotIndex, position));
  }

  const occupiedSlotIndexes = (zajecie, startSlotIndex) => {
    const start = slotMinutes[startSlotIndex];
    const durationMinutes = Number(zajecie.durationMinutes) || 15;
    const end = start + durationMinutes;
    const dayIndexes = slotIndexesByDay.get(slots[startSlotIndex].dayOfWeek) || [];
    const startPosition = slotPositionByIndex.get(startSlotIndex) ?? dayIndexes.length;
    const indexes = [];

    for (let position = startPosition; position < dayIndexes.length; position += 1) {
      const index = dayIndexes[position];
      if (slotMinutes[index] >= end) break;
      if (slotEndMinutes[index] > start) indexes.push(index);
    }
    return indexes;
  };
  const startSlotsByLessonAndOccupiedSlot = new Map();
  const occupiedSlotsByLessonAndStartSlot = new Map();
  zajecia.forEach((zajecie) => {
    const startsByOccupiedSlot = Array.from({ length: numSlots }, () => []);
    for (let startSlot = 0; startSlot < numSlots; startSlot += 1) {
      const occupiedSlots = occupiedSlotIndexes(zajecie, startSlot);
      occupiedSlotsByLessonAndStartSlot.set(`${zajecie.id}|${startSlot}`, occupiedSlots);
      occupiedSlots.forEach((occupiedSlot) => {
        startsByOccupiedSlot[occupiedSlot].push(startSlot);
      });
    }
    startSlotsByLessonAndOccupiedSlot.set(zajecie.id, startsByOccupiedSlot);
  });

  // 2. Zmienne decyzyjne x[z][s][r] – boolowskie
  /** @type {Array<Array<Array<any>>>} */
  const x = [];
  const unscheduledVariables = [];
  for (let z = 0; z < numZajecia; z++) {
    unscheduledVariables[z] = model.newBoolVar(`unscheduled_${zajecia[z].id}`);
    x[z] = [];
    const lesson = zajecia[z];
    const studentCount = Math.max(0, Number(lesson.studentCount) || 0);
    const lecturerAvailability = availability[lesson.wykladowca_id] || {};
    for (let s = 0; s < numSlots; s++) {
      x[z][s] = [];
      const occupiedSlots = occupiedSlotsByLessonAndStartSlot.get(`${lesson.id}|${s}`);
      const durationMinutes = Number(lesson.durationMinutes) || 15;
      const fitsInDay = occupiedSlots.length > 0
        && slotEndMinutes[occupiedSlots[occupiedSlots.length - 1]] >= slotMinutes[s] + durationMinutes;
      const lecturerAvailable = fitsInDay && occupiedSlots.every((occupiedSlot) => (
        lecturerAvailability[slots[occupiedSlot].id] !== false
      ));
      for (let r = 0; r < numRooms; r++) {
        const requiredRoomId = lesson.roomId;
        const roomCapacity = rooms[r].capacity == null ? null : Number(rooms[r].capacity);
        const roomEligible = (requiredRoomId == null || Number(rooms[r].id) === Number(requiredRoomId))
          && !(Number.isFinite(roomCapacity) && roomCapacity >= 0 && studentCount > roomCapacity);
        if (!roomEligible || !lecturerAvailable) {
          x[z][s][r] = null;
          continue;
        }
        const varName = `x_${zajecia[z].id}_${slots[s].id}_${rooms[r].id}`;
        x[z][s][r] = model.newBoolVar(varName);
      }
    }
  }

  const solutionHintByLessonId = new Map(
    solutionHint.map((assignment) => [assignment.lessonId, assignment])
  );
  for (let z = 0; z < numZajecia; z += 1) {
    const assignment = solutionHintByLessonId.get(zajecia[z].id);
    if (!assignment) continue;

    const s = slotIdx.get(assignment.slotId);
    const r = roomIdx.get(assignment.roomId);
    if (s == null || r == null || !x[z][s][r]) continue;

    model.addHint(x[z][s][r], true);
    model.addHint(unscheduledVariables[z], false);
  }

  // 3. Każde zajęcia są zaplanowane albo jawnie oznaczone jako niezaplanowane.
  for (let z = 0; z < numZajecia; z++) {
    const varsForLesson = [];
    for (let s = 0; s < numSlots; s++) {
      for (let r = 0; r < numRooms; r++) {
        if (x[z][s][r]) varsForLesson.push(x[z][s][r]);
      }
    }
    model.addExactlyOne([...varsForLesson, unscheduledVariables[z]]);
  }

  const getOccurrenceSignature = (lessonId) => {
    const lesson = zajecia[zajeciaIdx.get(lessonId)];
    const weekStart = Number(lesson.tydzien_od);
    const weekEnd = Number(lesson.tydzien_do);
    return JSON.stringify([
      lesson.data_rozpoczecia ?? null,
      lesson.data_zakonczenia ?? null,
      Number.isInteger(weekStart) && weekStart > 0 ? weekStart : 1,
      Number.isInteger(weekEnd) && weekEnd > 0 ? weekEnd : null,
      lesson.cykl_tygodniowy === 'co_2_tygodnie' ? 2 : 1,
    ]);
  };

  const lessonIntervals = new Map();
  const roomIntervals = new Map();
  const maxSlotMinute = slotMinutes.reduce((max, value) => Math.max(max, value), 0);

  const createStartVariable = (lesson, variables, coefficients, label) => {
    const startVariable = model.newIntVar(
      0,
      maxSlotMinute,
      `start_${label}_${lesson.id}`
    );
    model.addEquality(startVariable, LinearExpr.weightedSum(variables, coefficients));
    return startVariable;
  };

  const buildLessonInterval = (lessonId) => {
    if (lessonIntervals.has(lessonId)) return lessonIntervals.get(lessonId);
    const lessonIndex = zajeciaIdx.get(lessonId);
    if (lessonIndex == null) {
      lessonIntervals.set(lessonId, null);
      return null;
    }
    const lesson = zajecia[lessonIndex];
    const variables = [];
    const coefficients = [];
    for (let startSlot = 0; startSlot < numSlots; startSlot += 1) {
      for (let room = 0; room < numRooms; room += 1) {
        const variable = x[lessonIndex][startSlot][room];
        if (!variable) continue;
        variables.push(variable);
        coefficients.push(slotMinutes[startSlot]);
      }
    }
    if (variables.length === 0) {
      lessonIntervals.set(lessonId, null);
      return null;
    }
    const startVariable = createStartVariable(lesson, variables, coefficients, 'lesson');
    const duration = Number(lesson.durationMinutes) || 15;
    const interval = model.newOptionalIntervalVar(
      startVariable,
      duration,
      startVariable.plus(duration),
      unscheduledVariables[lessonIndex].not(),
      `lesson_${lesson.id}`
    );
    lessonIntervals.set(lessonId, interval);
    return interval;
  };

  const buildRoomInterval = (lessonId, roomIndex) => {
    const cacheKey = `${lessonId}|${roomIndex}`;
    if (roomIntervals.has(cacheKey)) return roomIntervals.get(cacheKey);
    const lessonIndex = zajeciaIdx.get(lessonId);
    if (lessonIndex == null) {
      roomIntervals.set(cacheKey, null);
      return null;
    }
    const lesson = zajecia[lessonIndex];
    const variables = [];
    const coefficients = [];
    for (let startSlot = 0; startSlot < numSlots; startSlot += 1) {
      const variable = x[lessonIndex][startSlot][roomIndex];
      if (!variable) continue;
      variables.push(variable);
      coefficients.push(slotMinutes[startSlot]);
    }
    if (variables.length === 0) {
      roomIntervals.set(cacheKey, null);
      return null;
    }
    const presence = model.newBoolVar(`room_present_${lesson.id}_${rooms[roomIndex].id}`);
    model.addEquality(presence, LinearExpr.sum(variables));
    const startVariable = createStartVariable(
      lesson, variables, coefficients, `room_${rooms[roomIndex].id}`
    );
    const duration = Number(lesson.durationMinutes) || 15;
    const interval = model.newOptionalIntervalVar(
      startVariable,
      duration,
      startVariable.plus(duration),
      presence,
      `room_${lesson.id}_${rooms[roomIndex].id}`
    );
    roomIntervals.set(cacheKey, interval);
    return interval;
  };

  const addNoOverlapForOccurrences = (lessonIds, intervalFactory) => {
    const groups = new Map();
    for (const lessonId of lessonIds) {
      const signature = getOccurrenceSignature(lessonId);
      if (!groups.has(signature)) groups.set(signature, []);
      groups.get(signature).push(lessonId);
    }
    const groupEntries = [...groups.values()]
      .map((ids) => ({
        ids,
        intervals: ids.map(intervalFactory).filter(Boolean),
      }))
      .filter((entry) => entry.intervals.length > 0);

    for (const entry of groupEntries) {
      if (entry.intervals.length > 1) model.addNoOverlap(entry.intervals);
    }
    for (let firstGroup = 0; firstGroup < groupEntries.length; firstGroup += 1) {
      for (let secondGroup = firstGroup + 1; secondGroup < groupEntries.length; secondGroup += 1) {
        if (!occurrencesOverlap(groupEntries[firstGroup].ids[0], groupEntries[secondGroup].ids[0])) continue;
        const intervals = [...groupEntries[firstGroup].intervals, ...groupEntries[secondGroup].intervals];
        if (intervals.length > 1) model.addNoOverlap(intervals);
      }
    }
  };

  const addPairNoOverlap = (firstId, secondId) => {
    if (!occurrencesOverlap(firstId, secondId)) return;
    const firstInterval = buildLessonInterval(firstId);
    const secondInterval = buildLessonInterval(secondId);
    if (firstInterval && secondInterval) model.addNoOverlap([firstInterval, secondInterval]);
  };

  // 4. Konflikty grup są sprawdzane tylko dla wspólnych tygodni wystąpień.
  const groupLessons = new Map();
  for (const z of zajecia) {
    if (z.grupa_id == null) continue;
    if (!groupLessons.has(z.grupa_id)) groupLessons.set(z.grupa_id, []);
    groupLessons.get(z.grupa_id).push(z.id);
  }
  for (const lessonIds of groupLessons.values()) {
    addNoOverlapForOccurrences(lessonIds, buildLessonInterval);
  }

  const isLecture = (lesson) => /wyklad/i.test(
    String(lesson.typ || '').replace(/[łŁ]/g, 'l').normalize('NFD').replace(/\p{Diacritic}/gu, '')
  );
  const isPractical = (lesson) => /cwic|lab|proj|sem/i.test(
    String(lesson.typ || '').normalize('NFD').replace(/\p{Diacritic}/gu, '')
  );
  for (let firstIndex = 0; firstIndex < zajecia.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < zajecia.length; secondIndex += 1) {
      const first = zajecia[firstIndex];
      const second = zajecia[secondIndex];
      if ((isLecture(first) && isPractical(second))
        || (isPractical(first) && isLecture(second))) {
        addPairNoOverlap(first.id, second.id);
      }
    }
  }

  // A missing group is unknown, so block its classes against every other class.
  const ungroupedIds = zajecia.filter((item) => item.grupa_id == null).map((item) => item.id);
  const addedUngroupedPairs = new Set();
  for (const ungroupedId of ungroupedIds) {
    for (const other of zajecia) {
      if (other.id === ungroupedId) continue;
      const pairKey = [ungroupedId, other.id].sort((a, b) => a - b).join('|');
      if (addedUngroupedPairs.has(pairKey)) continue;
      addedUngroupedPairs.add(pairKey);
      addPairNoOverlap(ungroupedId, other.id);
    }
  }

  const lessonsByStudent = new Map();
  for (const lesson of zajecia) {
    const students = lesson.student_ids instanceof Set
      ? lesson.student_ids
      : Array.isArray(lesson.student_ids)
        ? lesson.student_ids
        : [];
    for (const studentId of students) {
      if (studentId == null) continue;
      const studentKey = String(studentId);
      if (!lessonsByStudent.has(studentKey)) lessonsByStudent.set(studentKey, new Set());
      lessonsByStudent.get(studentKey).add(lesson.id);
    }
  }
  const studentConflictPairs = new Set();
  for (const lessonIds of lessonsByStudent.values()) {
    const uniqueLessonIds = [...lessonIds];
    for (let firstIndex = 0; firstIndex < uniqueLessonIds.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < uniqueLessonIds.length; secondIndex += 1) {
        const firstId = uniqueLessonIds[firstIndex];
        const secondId = uniqueLessonIds[secondIndex];
        const pairKey = [String(firstId), String(secondId)].sort().join('|');
        if (studentConflictPairs.has(pairKey)) continue;
        studentConflictPairs.add(pairKey);
        addPairNoOverlap(firstId, secondId);
      }
    }
  }

  // 5. Prowadzący nie może prowadzić dwóch równoczesnych zajęć w tym samym tygodniu.
  const lecturerLessons = new Map();
  for (const z of zajecia) {
    if (!lecturerLessons.has(z.wykladowca_id)) lecturerLessons.set(z.wykladowca_id, []);
    lecturerLessons.get(z.wykladowca_id).push(z.id);
  }
  for (const lessonIds of lecturerLessons.values()) {
    addNoOverlapForOccurrences(lessonIds, buildLessonInterval);
  }

  const adjacencyPairKeys = new Set((adjacencyPairs || []).map((pair) => (
    [pair.firstId, pair.secondId].sort().join('|')
  )));
  for (const pair of minimumBreakPairs) {
    const firstIndex = zajeciaIdx.get(pair.firstId);
    const secondIndex = zajeciaIdx.get(pair.secondId);
    if (firstIndex == null || secondIndex == null || !occurrencesOverlap(pair.firstId, pair.secondId)) continue;

    const minimumBreakMinutes = Math.max(0, Number(pair.minutes) || 0);
    for (let firstSlot = 0; firstSlot < numSlots; firstSlot += 1) {
      const firstStart = slotMinutes[firstSlot];
      const firstEnd = firstStart + (Number(zajecia[firstIndex].durationMinutes) || 15);
      const day = slots[firstSlot].dayOfWeek;
      const segments = pair.segmentsByDay?.[day] || [];
      if (!segments.some((segment) => firstStart >= segment.start && firstEnd <= segment.end)) continue;

      for (const secondSlot of slotIndexesByDay.get(day) || []) {
        const secondStart = slotMinutes[secondSlot];
        if (secondStart >= firstEnd + minimumBreakMinutes) break;
        const secondEnd = secondStart + (Number(zajecia[secondIndex].durationMinutes) || 15);
        if (secondEnd <= firstStart - minimumBreakMinutes) continue;
        if (!segments.some((segment) => secondStart >= segment.start && secondEnd <= segment.end)) continue;

        const gap = firstEnd <= secondStart
          ? secondStart - firstEnd
          : secondEnd <= firstStart
            ? firstStart - secondEnd
            : -1;
        if (gap >= minimumBreakMinutes) continue;
        const isPreferredAdjacentPair = gap === 0
          && adjacencyPairKeys.has([pair.firstId, pair.secondId].sort().join('|'));
        if (isPreferredAdjacentPair) continue;
        const variables = [...x[firstIndex][firstSlot], ...x[secondIndex][secondSlot]].filter(Boolean);
        if (variables.length > 1) model.addAtMostOne(variables);
      }
    }
  }

  // Existing plans are fixed lecturer bookings that the new schedule must avoid.
  for (const conflict of externalConflicts) {
    const lessonIndex = zajeciaIdx.get(conflict.lessonId);
    if (lessonIndex == null) continue;
    for (let startSlot = 0; startSlot < numSlots; startSlot += 1) {
      if (slots[startSlot].dayOfWeek !== conflict.day) continue;
      const [hours, minutes] = slots[startSlot].startTime.split(':').map(Number);
      const start = hours * 60 + minutes;
      const end = start + (Number(zajecia[lessonIndex].durationMinutes) || 15);
      const overlaps = start < conflict.end && end > conflict.start;
      const inSameSegment = (conflict.segments || []).some((segment) => (
        start >= segment.start
        && end <= segment.end
        && conflict.start >= segment.start
        && conflict.end <= segment.end
      ));
      const gap = start >= conflict.end
        ? start - conflict.end
        : conflict.start >= end
          ? conflict.start - end
          : -1;
      const insufficientBreak = inSameSegment
        && gap >= 0
        && gap < (Number(conflict.minimumBreakMinutes) || 0);
      if (!overlaps && !insufficientBreak) continue;
      for (let room = 0; room < numRooms; room += 1) {
        if (x[lessonIndex][startSlot][room]) model.addEquality(x[lessonIndex][startSlot][room], 0);
      }
    }
  }

  // 6. Ta sama sala może być użyta ponownie w innym tygodniu.
  for (let roomIndex = 0; roomIndex < numRooms; roomIndex += 1) {
    addNoOverlapForOccurrences(
      zajecia.map((item) => item.id),
      (lessonId) => buildRoomInterval(lessonId, roomIndex)
    );
  }

  // 8. Funkcja celu: minimalizacja kar i maksymalizacja spełnionych preferencji miękkich.
  const objectiveVariables = [];
  const objectiveCoefficients = [];
  let objectiveMagnitudeForUnscheduledPenalty;
  const maximumPlacementPenaltyMagnitudeByLesson = new Map();
  const preferredDays = Array.isArray(softConstraints.preferredDays)
    ? softConstraints.preferredDays
    : [];
  const preferredDayPenalty = Number(softConstraints.preferredDayPenalty) || 30;
  const preferredStartWeight = Number(softConstraints.preferredStartWeight) || 120;
  const windowPreference = Math.min(100, Math.max(0, Number(softConstraints.windowPreference) || 0));
  const spreadPreference = Math.min(100, Math.max(0, Number(softConstraints.spreadPreference) || 0));
  const latePreference = Number(softConstraints.latePreference) || 0;
  const preferredTimeRange = softConstraints.preferredTimeRange || null;
  const maxWindowMinutes = Number.isFinite(Number(softConstraints.maxWindowMinutes))
    && softConstraints.maxWindowMinutes != null
    ? Math.max(0, Number(softConstraints.maxWindowMinutes))
    : null;
  for (const z of zajecia) {
    const zIdx = zajeciaIdx.get(z.id);
    const lecturerId = z.wykladowca_id;
    const lecturerPrefs = preferences[lecturerId] || {};
    for (let s = 0; s < numSlots; s++) {
      const slotId = slots[s].id;
      const [hours, minutes] = slots[s].startTime.split(':').map(Number);
      const startMinutes = hours * 60 + minutes;
      const lecturerPreferencePenalty = Number(lecturerPrefs[slotId]) || 0;
      let preferredStartPenalty = 0;
      let preferredDayPenaltyForSlot = 0;
      let timeOfDayPenalty = getPreferredTimeRangePenalty(startMinutes, preferredTimeRange);
      if (z.preferredStart != null) {
        preferredStartPenalty = Math.abs(startMinutes - Number(z.preferredStart)) * preferredStartWeight;
      }
      if (preferredDays.length > 0 && !preferredDays.includes(slots[s].dayOfWeek)) {
        preferredDayPenaltyForSlot = preferredDayPenalty;
      }
      if (latePreference > 0) {
        timeOfDayPenalty += Math.max(0, Math.round(((startMinutes - 8 * 60) * latePreference) / 60));
      }
      const penaltyComponents = [
        lecturerPreferencePenalty,
        preferredStartPenalty,
        preferredDayPenaltyForSlot,
        timeOfDayPenalty,
      ];
      const penalty = penaltyComponents.reduce((total, component) => total + component, 0);
      const placementPenaltyMagnitude = penaltyComponents.reduce(
        (total, component) => total + Math.abs(component),
        0
      );
      if (!maximumPlacementPenaltyMagnitudeByLesson.has(z.id)) {
        maximumPlacementPenaltyMagnitudeByLesson.set(z.id, 0);
      }
      maximumPlacementPenaltyMagnitudeByLesson.set(
        z.id,
        Math.max(maximumPlacementPenaltyMagnitudeByLesson.get(z.id), placementPenaltyMagnitude)
      );
      for (let r = 0; r < numRooms; r += 1) {
        if (penalty !== 0 && x[zIdx][s][r]) {
          objectiveVariables.push(x[zIdx][s][r]);
          objectiveCoefficients.push(penalty);
        }
      }
    }
  }

  const placementVariables = new Map();
  for (let z = 0; z < numZajecia; z++) {
    for (let s = 0; s < numSlots; s++) {
      const roomVariables = x[z][s].filter(Boolean);
      if (roomVariables.length === 0) continue;

      const placement = model.newBoolVar(`placement_${zajecia[z].id}_${slots[s].id}`);
      model.addMaxEquality(placement, roomVariables);
      placementVariables.set(`${zajecia[z].id}|${s}`, placement);
    }
  }

  let maximumWindowPenaltyMagnitude = 0;
  if (maxWindowMinutes != null) {
    const maxEmptyPeriods = Math.floor(maxWindowMinutes / 15);
    const lessonIdsByStudentSchedule = new Map();
    for (let lessonIndex = 0; lessonIndex < numZajecia; lessonIndex += 1) {
      const lesson = zajecia[lessonIndex];
      const studentIds = lesson.student_ids instanceof Set
        ? [...lesson.student_ids]
        : Array.isArray(lesson.student_ids) ? lesson.student_ids : [];
      const memberships = [
        ...studentIds
          .filter((studentId) => studentId != null)
          .map((studentId) => `student:${studentId}`),
        ...(Array.isArray(lesson.student_group_ids) ? lesson.student_group_ids : [])
          .filter((groupId) => groupId != null && String(groupId).trim())
          .map((groupId) => `group:${groupId}`),
      ];
      for (const membership of new Set(memberships)) {
        if (!lessonIdsByStudentSchedule.has(membership)) {
          lessonIdsByStudentSchedule.set(membership, new Set());
        }
        lessonIdsByStudentSchedule.get(membership).add(lesson.id);
      }
    }

    const uniqueStudentSchedules = new Map();
    for (const lessonIds of lessonIdsByStudentSchedule.values()) {
      if (lessonIds.size < 2) continue;
      const orderedLessonIds = [...lessonIds].sort((first, second) => String(first).localeCompare(String(second)));
      const signature = JSON.stringify(orderedLessonIds);
      if (!uniqueStudentSchedules.has(signature)) {
        uniqueStudentSchedules.set(signature, orderedLessonIds);
      }
    }

    let studentScheduleIndex = 0;
    for (const lessonIds of uniqueStudentSchedules.values()) {
      const scheduleLessons = lessonIds
        .map((lessonId) => zajecia[zajeciaIdx.get(lessonId)])
        .filter(Boolean);
      const dayCells = new Map();
      for (const lesson of scheduleLessons) {
        const durationMinutes = Number(lesson.durationMinutes) || 15;
        for (let startSlot = 0; startSlot < numSlots; startSlot += 1) {
          const placement = placementVariables.get(`${lesson.id}|${startSlot}`);
          if (!placement) continue;
          const day = slots[startSlot].dayOfWeek;
          if (!dayCells.has(day)) dayCells.set(day, new Map());
          const cells = dayCells.get(day);
          for (let minute = slotMinutes[startSlot]; minute < slotMinutes[startSlot] + durationMinutes; minute += 15) {
            if (!cells.has(minute)) cells.set(minute, []);
            cells.get(minute).push(placement);
          }
        }
      }

      for (const [day, placementCandidatesByMinute] of dayCells) {
        const daySlots = slotIndexesByDay.get(day) || [];
        if (daySlots.length === 0) continue;
        const firstMinute = Math.min(...daySlots.map((slotIndex) => slotMinutes[slotIndex]));
        const lastMinute = Math.max(...daySlots.map((slotIndex) => slotEndMinutes[slotIndex]));
        const occupied = [];
        for (let minute = firstMinute; minute < lastMinute; minute += 15) {
          const active = model.newBoolVar(`student_occupied_${studentScheduleIndex}_${day}_${minute}`);
          const candidates = placementCandidatesByMinute.get(minute) || [];
          if (candidates.length > 0) {
            model.addMaxEquality(active, candidates);
          } else {
            model.addEquality(active, 0);
          }
          occupied.push(active);
        }

        for (let index = 0; index < occupied.length; index += 1) {
          const nextPeriods = occupied.slice(index + 1, index + maxEmptyPeriods + 2);
          const laterPeriods = occupied.slice(index + maxEmptyPeriods + 2);
          if (laterPeriods.length === 0) continue;

          const nextOccupied = model.newBoolVar(`student_next_occupied_${studentScheduleIndex}_${day}_${index}`);
          const laterOccupied = model.newBoolVar(`student_later_occupied_${studentScheduleIndex}_${day}_${index}`);
          if (nextPeriods.length > 0) {
            model.addMaxEquality(nextOccupied, nextPeriods);
          } else {
            model.addEquality(nextOccupied, 0);
          }
          model.addMaxEquality(laterOccupied, laterPeriods);
          model.addBoolOr([occupied[index].not(), nextOccupied, laterOccupied.not()]);
        }
      }
      studentScheduleIndex += 1;
    }
  }

  if (windowPreference > 0) {
    const windowGapCapMinutes = Number(process.env.SOLVER_WINDOW_CAP) || Infinity;
    const lessonsByLecturer = new Map();
    zajecia.forEach((lesson) => {
      if (lesson.wykladowca_id == null) return;
      if (!lessonsByLecturer.has(lesson.wykladowca_id)) lessonsByLecturer.set(lesson.wykladowca_id, []);
      lessonsByLecturer.get(lesson.wykladowca_id).push(lesson);
    });

    for (const lecturerLessons of lessonsByLecturer.values()) {
      for (let firstIndex = 0; firstIndex < lecturerLessons.length; firstIndex += 1) {
        const firstLesson = lecturerLessons[firstIndex];
        for (let secondIndex = firstIndex + 1; secondIndex < lecturerLessons.length; secondIndex += 1) {
          const secondLesson = lecturerLessons[secondIndex];
          if (!occurrencesOverlap(firstLesson.id, secondLesson.id)) continue;
          for (const [earlierLesson, laterLesson] of [
            [firstLesson, secondLesson],
            [secondLesson, firstLesson],
          ]) {
              const earlierLessonIndex = zajeciaIdx.get(earlierLesson.id);
              const laterLessonIndex = zajeciaIdx.get(laterLesson.id);
              const earlierDuration = Number(earlierLesson.durationMinutes) || 15;
              const potentialInterveningLessons = lecturerLessons.filter((lesson) => (
                lesson.id !== earlierLesson.id
                && lesson.id !== laterLesson.id
                && occurrencesOverlap(earlierLesson.id, lesson.id)
                && occurrencesOverlap(laterLesson.id, lesson.id)
              ));

              for (let earlierSlot = 0; earlierSlot < numSlots; earlierSlot += 1) {
                const earlierPlacement = placementVariables.get(`${earlierLesson.id}|${earlierSlot}`);
                if (!earlierPlacement) continue;
                const earlierStart = slotMinutes[earlierSlot];
                const earlierEnd = earlierStart + earlierDuration;
                const day = slots[earlierSlot].dayOfWeek;

                for (let laterSlot = 0; laterSlot < numSlots; laterSlot += 1) {
                  if (slots[laterSlot].dayOfWeek !== day) continue;
                  const laterStart = slotMinutes[laterSlot];
                  const gapMinutes = laterStart - earlierEnd;
                  if (gapMinutes <= 15) continue;
                  if (gapMinutes > windowGapCapMinutes) continue;

                  const laterPlacement = placementVariables.get(`${laterLesson.id}|${laterSlot}`);
                  if (!laterPlacement) continue;
                  const interveningPlacements = [];
                  for (const interveningLesson of potentialInterveningLessons) {
                    const interveningDuration = Number(interveningLesson.durationMinutes) || 15;
                    for (let interveningSlot = 0; interveningSlot < numSlots; interveningSlot += 1) {
                      if (slots[interveningSlot].dayOfWeek !== day) continue;
                      const interveningStart = slotMinutes[interveningSlot];
                      if (interveningStart >= laterStart
                        || interveningStart + interveningDuration <= earlierEnd) continue;
                      const placement = placementVariables.get(`${interveningLesson.id}|${interveningSlot}`);
                      if (placement) interveningPlacements.push(placement);
                    }
                  }

                  const gap = model.newBoolVar(`window_gap_${earlierLessonIndex}_${earlierSlot}_${laterLessonIndex}_${laterSlot}`);
                  const activeGapLiterals = [earlierPlacement, laterPlacement, ...interveningPlacements.map((placement) => placement.not())];
                  model.addBoolAnd(activeGapLiterals).onlyEnforceIf(gap);
                  model.addBoolOr([
                    earlierPlacement.not(),
                    laterPlacement.not(),
                    ...interveningPlacements,
                    gap,
                  ]);
                  if (windowPreference > 0) {
                    const penalty = (gapMinutes - 15) * windowPreference * 5;
                    objectiveVariables.push(gap);
                    objectiveCoefficients.push(penalty);
                    maximumWindowPenaltyMagnitude += penalty;
                  }
              }
              }
            }
          }
      }
    }
  }

  const spreadDays = [...slotIndexesByDay.keys()];
  let maximumSpreadPenaltyMagnitude = 0;
  if (spreadPreference > 0 && spreadDays.length > 1 && numZajecia > 0) {
    const dailyPlacementVariables = spreadDays.map((day) => {
      const placements = [];
      for (let z = 0; z < numZajecia; z += 1) {
        for (const slotIndex of slotIndexesByDay.get(day) || []) {
          const placement = placementVariables.get(`${zajecia[z].id}|${slotIndex}`);
          if (placement) placements.push(placement);
        }
      }
      return placements;
    });
    const dailyCounts = dailyPlacementVariables.map((placements, index) => {
      const count = model.newIntVar(0, numZajecia, `planned_count_day_${index}`);
      model.addEquality(count, placements.length > 0 ? LinearExpr.sum(placements) : 0);
      return count;
    });
    const totalPlannedCount = model.newIntVar(0, numZajecia, 'total_planned_count');
    model.addEquality(totalPlannedCount, LinearExpr.sum(dailyCounts));
    dailyCounts.forEach((count, index) => {
      const deviation = model.newIntVar(0, numZajecia * spreadDays.length, `day_spread_deviation_${index}`);
      const difference = LinearExpr.weightedSum(
        [count, totalPlannedCount],
        [spreadDays.length, -1]
      );
      model.addAbsEquality(deviation, difference);
      objectiveVariables.push(deviation);
      objectiveCoefficients.push(spreadPreference);
    });
    maximumSpreadPenaltyMagnitude = numZajecia * spreadDays.length ** 2 * spreadPreference;
  }

  for (const pair of groupingPairs) {
    const firstIndex = zajeciaIdx.get(pair.firstId);
    const secondIndex = zajeciaIdx.get(pair.secondId);
    if (firstIndex == null || secondIndex == null) continue;

    for (let slot = 0; slot < numSlots; slot += 1) {
      for (let room = 0; room < numRooms; room += 1) {
        const firstPlacement = x[firstIndex][slot][room];
        const secondPlacement = x[secondIndex][slot][room];
        if (!firstPlacement || !secondPlacement) continue;
        const grouped = model.newBoolVar(`grouped_${pair.firstId}_${pair.secondId}_${slot}_${room}`);
        model.addBoolAnd([firstPlacement, secondPlacement]).onlyEnforceIf(grouped);
        model.addBoolOr([firstPlacement.not(), secondPlacement.not(), grouped]);
        objectiveVariables.push(grouped);
        objectiveCoefficients.push(-150000);
      }
    }
  }
  objectiveMagnitudeForUnscheduledPenalty = [...maximumPlacementPenaltyMagnitudeByLesson.values()]
    .reduce((total, magnitude) => total + magnitude, 0)
    + maximumWindowPenaltyMagnitude
    + maximumSpreadPenaltyMagnitude
    + groupingPairs.filter((pair) => (
      zajeciaIdx.has(pair.firstId) && zajeciaIdx.has(pair.secondId)
    )).length * 150000;

  const adjacencyGraph = new Map();
  for (const pair of adjacencyPairs || []) {
    if (!adjacencyGraph.has(pair.firstId)) adjacencyGraph.set(pair.firstId, new Set());
    if (!adjacencyGraph.has(pair.secondId)) adjacencyGraph.set(pair.secondId, new Set());
    adjacencyGraph.get(pair.firstId).add(pair.secondId);
    adjacencyGraph.get(pair.secondId).add(pair.firstId);
  }

  const visitedAdjacencyItems = new Set();
  for (const itemId of adjacencyGraph.keys()) {
    if (visitedAdjacencyItems.has(itemId)) continue;
    const component = [];
    const pending = [itemId];
    visitedAdjacencyItems.add(itemId);
    while (pending.length > 0) {
      const currentId = pending.pop();
      component.push(currentId);
      for (const neighborId of adjacencyGraph.get(currentId) || []) {
        if (visitedAdjacencyItems.has(neighborId)) continue;
        visitedAdjacencyItems.add(neighborId);
        pending.push(neighborId);
      }
    }

    if (component.length < 3) continue;
    for (let s = 0; s < numSlots; s++) {
      const startsInComponent = component
        .map((itemId) => placementVariables.get(`${itemId}|${s}`))
        .filter(Boolean);
      if (startsInComponent.length > 1) model.addAtMostOne(startsInComponent);
    }
  }

  const slotsByDayAndStart = new Map();
  slots.forEach((slot, index) => {
    const key = `${slot.dayOfWeek}|${slotMinutes[index]}`;
    if (!slotsByDayAndStart.has(key)) slotsByDayAndStart.set(key, []);
    slotsByDayAndStart.get(key).push(index);
  });

  for (const pair of adjacencyPairs || []) {
    const firstIndex = zajeciaIdx.get(pair.firstId);
    const secondIndex = zajeciaIdx.get(pair.secondId);
    if (firstIndex == null || secondIndex == null) continue;

    for (let firstSlot = 0; firstSlot < numSlots; firstSlot++) {
      const day = slots[firstSlot].dayOfWeek;
      const firstStart = slotMinutes[firstSlot];
      const firstEnd = firstStart + (Number(zajecia[firstIndex].durationMinutes) || 15);
      const secondDuration = Number(zajecia[secondIndex].durationMinutes) || 15;
      const secondSlots = [
        ...(slotsByDayAndStart.get(`${day}|${firstEnd}`) || []),
        ...(slotsByDayAndStart.get(`${day}|${firstStart - secondDuration}`) || []),
      ];

      for (const secondSlot of secondSlots) {
        const firstPlacement = placementVariables.get(`${pair.firstId}|${firstSlot}`);
        const secondPlacement = placementVariables.get(`${pair.secondId}|${secondSlot}`);
        if (!firstPlacement || !secondPlacement) continue;

        const adjacent = model.newBoolVar(`adjacent_${pair.firstId}_${firstSlot}_${pair.secondId}_${secondSlot}`);
        model.addBoolAnd([firstPlacement, secondPlacement]).onlyEnforceIf(adjacent);
        model.addBoolOr([firstPlacement.not(), secondPlacement.not(), adjacent]);
        objectiveVariables.push(adjacent);
        const adjacencyBonus = Math.abs(Number(pair.bonus) || 10000);
        objectiveCoefficients.push(-adjacencyBonus);
      }
    }
  }
  objectiveMagnitudeForUnscheduledPenalty += (adjacencyPairs || [])
    .filter((pair) => zajeciaIdx.has(pair.firstId) && zajeciaIdx.has(pair.secondId))
    .reduce((total, pair) => total + Math.abs(Number(pair.bonus) || 10000), 0);
  const unscheduledPenaltyPerLesson = objectiveMagnitudeForUnscheduledPenalty + 1;
  // Każda niezaplanowana lekcja wnosi tę karę osobno do funkcji celu.
  unscheduledVariables.forEach((variable) => {
    objectiveVariables.push(variable);
    objectiveCoefficients.push(unscheduledPenaltyPerLesson);
  });
  const objectiveExpr = LinearExpr.weightedSum(objectiveVariables, objectiveCoefficients);
  model.minimize(objectiveExpr);

  if (process.env.SOLVER_DEBUG) {
    const proto = model.proto();
    console.error('[solver-debug]', JSON.stringify({
      lessons: numZajecia,
      slots: numSlots,
      rooms: numRooms,
      variables: proto.variables?.length ?? null,
      constraints: proto.constraints?.length ?? null,
      objectiveTerms: objectiveVariables.length,
      maxTimeSeconds: timeLimitSeconds,
    }));
  }

  // 9. Rozwiązywanie
  const solver = new CpSolver();
  solver.parameters.maxTimeInSeconds = timeLimitSeconds;
  solver.parameters.numWorkers = 1;
  //solver.parameters.maxMemoryInMb = 4000;
  const startTime = Date.now();
  const response = await solver.solve(model);
  const solveTime = (Date.now() - startTime) / 1000;

  const status = solver.statusName(response.status);
  if (process.env.SOLVER_DEBUG) {
    console.error('[solver-result]', JSON.stringify({
      status,
      solveTimeSeconds: solveTime,
      objectiveValue: ['OPTIMAL', 'FEASIBLE'].includes(String(status).toUpperCase())
        ? solver.objectiveValue()
        : null,
    }));
  }
  const hasSolution = ['OPTIMAL', 'FEASIBLE'].includes(String(status).toUpperCase());

  // 10. Ekstrakcja wyników
  /** @type {import('./types.js').PlanEntry[]} */
  const planEntries = [];
  const selectedPlacements = new Map();
  for (let z = 0; hasSolution && z < numZajecia; z++) {
    for (let s = 0; s < numSlots; s++) {
      for (let r = 0; r < numRooms; r++) {
        if (x[z][s][r] && solver.value(x[z][s][r]) === 1) {
          selectedPlacements.set(zajecia[z].id, { slotIndex: s, roomIndex: r });
          planEntries.push({
            zajecia_id: zajecia[z].id,
            sala_id: rooms[r].id,
            slot_id: slots[s].id,
            day_of_week: slots[s].dayOfWeek,
            time_day: slots[s].startTime,
          });
        }
      }
    }
  }

  const unscheduledLessons = hasSolution
    ? unscheduledVariables.filter((variable) => solver.value(variable) === 1).length
    : numZajecia;
  const objectiveBreakdown = hasSolution ? {
    lecturerPreferencePenalty: 0,
    preferredStartPenalty: 0,
    preferredDayPenalty: 0,
    lateHourPenalty: 0,
    windowGapPenalty: 0,
    spreadPenalty: 0,
    groupingBonus: 0,
    adjacencyBonus: 0,
    unscheduledPenalty: unscheduledLessons * unscheduledPenaltyPerLesson,
    total: 0,
  } : null;
  const solverObjectiveValue = hasSolution ? solver.objectiveValue() : null;

  if (objectiveBreakdown) {
    for (let z = 0; z < numZajecia; z += 1) {
      const placement = selectedPlacements.get(zajecia[z].id);
      if (!placement) continue;

      const lecturerPrefs = preferences[zajecia[z].wykladowca_id] || {};
      objectiveBreakdown.lecturerPreferencePenalty += Number(lecturerPrefs[slots[placement.slotIndex].id]) || 0;

      if (zajecia[z].preferredStart != null) {
        objectiveBreakdown.preferredStartPenalty += Math.abs(
          slotMinutes[placement.slotIndex] - Number(zajecia[z].preferredStart)
        ) * preferredStartWeight;
      }
      if (preferredDays.length > 0 && !preferredDays.includes(slots[placement.slotIndex].dayOfWeek)) {
        objectiveBreakdown.preferredDayPenalty += preferredDayPenalty;
      }
      objectiveBreakdown.lateHourPenalty += getPreferredTimeRangePenalty(
        slotMinutes[placement.slotIndex],
        preferredTimeRange
      );
      if (latePreference > 0) {
        objectiveBreakdown.lateHourPenalty += Math.max(
          0,
          Math.round(((slotMinutes[placement.slotIndex] - 8 * 60) * latePreference) / 60)
        );
      }
    }

    const assignedByLecturerAndDay = new Map();
    for (const [lessonId, placement] of selectedPlacements) {
      const lesson = zajecia[zajeciaIdx.get(lessonId)];
      const day = slots[placement.slotIndex].dayOfWeek;
      if (lesson.wykladowca_id == null) continue;
      const key = `${lesson.wykladowca_id}|${day}`;
      if (!assignedByLecturerAndDay.has(key)) assignedByLecturerAndDay.set(key, []);
      assignedByLecturerAndDay.get(key).push({
        lesson,
        start: slotMinutes[placement.slotIndex],
        day,
      });
    }
    for (const assignments of assignedByLecturerAndDay.values()) {
      assignments.sort((left, right) => left.start - right.start);
      for (let firstIndex = 0; firstIndex < assignments.length; firstIndex += 1) {
        const first = assignments[firstIndex];
        const firstEnd = first.start + (Number(first.lesson.durationMinutes) || 15);
        for (let secondIndex = firstIndex + 1; secondIndex < assignments.length; secondIndex += 1) {
          const second = assignments[secondIndex];
          if (!occurrencesOverlap(first.lesson.id, second.lesson.id)) continue;
          const gapMinutes = second.start - firstEnd;
          if (gapMinutes <= 15) continue;
          const hasInterveningLesson = assignments.some((intervening, index) => {
            if (index === firstIndex || index === secondIndex
              || !occurrencesOverlap(first.lesson.id, intervening.lesson.id)
              || !occurrencesOverlap(second.lesson.id, intervening.lesson.id)) return false;
            const interveningEnd = intervening.start + (Number(intervening.lesson.durationMinutes) || 15);
            return intervening.start < second.start && interveningEnd > firstEnd;
          });
          if (!hasInterveningLesson) {
            objectiveBreakdown.windowGapPenalty += (gapMinutes - 15) * windowPreference * 5;
          }
        }
      }
    }

    if (spreadPreference > 0 && spreadDays.length > 1) {
      const dailyCounts = new Map(spreadDays.map((day) => [day, 0]));
      planEntries.forEach((entry) => {
        if (dailyCounts.has(entry.day_of_week)) {
          dailyCounts.set(entry.day_of_week, dailyCounts.get(entry.day_of_week) + 1);
        }
      });
      const totalPlanned = [...dailyCounts.values()].reduce((sum, count) => sum + count, 0);
      objectiveBreakdown.spreadPenalty = [...dailyCounts.values()].reduce(
        (sum, count) => sum + Math.abs(count * spreadDays.length - totalPlanned) * spreadPreference,
        0
      );
    }

    for (const pair of groupingPairs) {
      const firstPlacement = selectedPlacements.get(pair.firstId);
      const secondPlacement = selectedPlacements.get(pair.secondId);
      if (firstPlacement
        && secondPlacement
        && firstPlacement.slotIndex === secondPlacement.slotIndex
        && firstPlacement.roomIndex === secondPlacement.roomIndex) {
        objectiveBreakdown.groupingBonus -= 150000;
      }
    }

    for (const pair of adjacencyPairs || []) {
      const firstPlacement = selectedPlacements.get(pair.firstId);
      const secondPlacement = selectedPlacements.get(pair.secondId);
      if (!firstPlacement || !secondPlacement) continue;

      const firstSlot = slots[firstPlacement.slotIndex];
      const secondSlot = slots[secondPlacement.slotIndex];
      if (firstSlot.dayOfWeek !== secondSlot.dayOfWeek) continue;

      const firstEnd = slotMinutes[firstPlacement.slotIndex]
        + (Number(zajecia[zajeciaIdx.get(pair.firstId)].durationMinutes) || 15);
      const secondEnd = slotMinutes[secondPlacement.slotIndex]
        + (Number(zajecia[zajeciaIdx.get(pair.secondId)].durationMinutes) || 15);
      if (firstEnd === slotMinutes[secondPlacement.slotIndex]
        || secondEnd === slotMinutes[firstPlacement.slotIndex]) {
        objectiveBreakdown.adjacencyBonus -= Math.abs(Number(pair.bonus) || 10000);
      }
    }

    objectiveBreakdown.total = objectiveBreakdown.lecturerPreferencePenalty
      + objectiveBreakdown.preferredStartPenalty
      + objectiveBreakdown.preferredDayPenalty
      + objectiveBreakdown.lateHourPenalty
      + objectiveBreakdown.windowGapPenalty
      + objectiveBreakdown.spreadPenalty
      + objectiveBreakdown.groupingBonus
      + objectiveBreakdown.adjacencyBonus
      + objectiveBreakdown.unscheduledPenalty;
  }

  // 11. Raport
  /** @type {import('./types.js').ReportContent} */
  const reportContent = {
    status,
    totalZajecia: numZajecia,
    plannedEntries: planEntries.length,
    unscheduledLessons,
    unscheduledPenalty: unscheduledLessons * unscheduledPenaltyPerLesson,
    unscheduledPenaltyPerLesson,
    objectiveBreakdown,
    solverObjectiveValue,
    solverObjectiveSource: 'cp-sat',
    objectiveValue: solverObjectiveValue,
    solveTimeSeconds: solveTime,
  };

  return {
    status,
    planEntries,
    report: {
      zawartosc: JSON.stringify(reportContent),
    },
  };
}
