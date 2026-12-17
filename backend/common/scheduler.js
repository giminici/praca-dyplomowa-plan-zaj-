const {
  weekdays,
  dayLabels,
  getSemesterNumbers,
  parseTime,
  formatTime,
  normalizeDay,
  formatDuration,
  buildSlots,
  toNumericIds,
  buildItemsFromRows,
  calculateBadGaps, // Dodano import calculateBadGaps
  shuffleArray,
} = require('./utils');
const { resolveOptimizationProfile } = require('./optimization-profiles');
const { calculateSoftConstraintStats } = require('./soft-constraint-stats');
const { normalizePlanSpecialization } = require('./manual-plan-specialization');
const { getCurrentPlanSelections } = require('./current-plan-selections');

const getPreferredTimeRangePenalty = (startMinutes, preferredTimeRange) => {
  if (!preferredTimeRange) return 0;
  return Math.max(
    preferredTimeRange.start - startMinutes,
    0,
    startMinutes - preferredTimeRange.end
  );
};

const getPlanVariantIdentity = (planKey) => {
  const parts = String(planKey || '').split('|');
  if (parts.length !== 3) return null;
  const modeIndex = parts.findIndex((part, index) => index > 0
    && ['ST', 'STAC', 'NST', 'NSTAC'].includes(String(part).trim().toUpperCase()));
  if (modeIndex < 0) return null;
  const mode = ['NST', 'NSTAC'].includes(parts[modeIndex].trim().toUpperCase()) ? 'NSTAC' : 'STAC';
  const semester = getSemesterNumbers(parts[0]);
  return semester.map((value) => `${value}|${mode}|${normalizePlanSpecialization(parts[modeIndex === 1 ? 2 : 1])}`);
};

const removeOverriddenManualVariants = async (client, generatedResults) => {
  const generatedIdentities = new Set(Object.keys(generatedResults || {}).flatMap((key) => getPlanVariantIdentity(key) || []));
  if (!generatedIdentities.size) return;
  const manualPlans = await client.query(
    `SELECT p.id_plan, r.zawartosc
     FROM plan p JOIN raport r ON r.plan_id_fk = p.id_plan
     WHERE r.zawartosc->'metadata'->>'manual' = 'true'
     FOR UPDATE OF p, r`
  );
  for (const row of manualPlans.rows) {
    const report = row.zawartosc && typeof row.zawartosc === 'object' ? row.zawartosc : JSON.parse(row.zawartosc);
    const results = report?.results;
    if (!results || typeof results !== 'object' || Array.isArray(results)) continue;
    const removedIds = new Set();
    let removedVariant = false;
    Object.keys(results).forEach((key) => {
      if (!(getPlanVariantIdentity(key) || []).some((identity) => generatedIdentities.has(identity))) return;
      removedVariant = true;
      (Array.isArray(results[key]?.plan) ? results[key].plan : []).forEach((entry) => {
        const id = Number(entry.sourceId ?? entry.courseId);
        if (Number.isSafeInteger(id)) removedIds.add(id);
      });
      delete results[key];
    });
    if (!removedVariant) continue;
    if (Object.keys(results).length === 0) {
      await client.query('DELETE FROM plan_zajec WHERE plan_id = $1', [row.id_plan]);
      await client.query('DELETE FROM raport WHERE plan_id_fk = $1', [row.id_plan]);
      await client.query('DELETE FROM plan WHERE id_plan = $1', [row.id_plan]);
      continue;
    }
    await client.query('UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1', [row.id_plan, JSON.stringify(report)]);
    const remainingIds = new Set(Object.values(results).flatMap((variant) => Array.isArray(variant?.plan) ? variant.plan : [])
      .map((entry) => Number(entry.sourceId ?? entry.courseId)).filter(Number.isSafeInteger));
    const obsoleteIds = [...removedIds].filter((id) => !remainingIds.has(id));
    if (obsoleteIds.length) await client.query('DELETE FROM plan_zajec WHERE plan_id = $1 AND zajecia_id = ANY($2::int[])', [row.id_plan, obsoleteIds]);
  }
};

const normalizePreferenceWeight = (value, fallback = 50) => {
  if (value == null || value === '') return fallback;
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return fallback;
  return Math.min(100, Math.max(0, numericValue));
};

let cpSatQueue = Promise.resolve();
const runCpSatExclusively = (callback) => {
  const result = cpSatQueue.then(callback);
  cpSatQueue = result.then(() => undefined, () => undefined);
  return result;
};

const haveCommonStudents = (studentsA, studentsB) => {
  if (!studentsA || !studentsB || !(studentsA instanceof Set) || !(studentsB instanceof Set) || studentsA.size === 0 || studentsB.size === 0) {
    return false;
  }
  const [smallerSet, largerSet] = studentsA.size < studentsB.size
    ? [studentsA, studentsB]
    : [studentsB, studentsA];
  for (const studentId of smallerSet) {
    if (largerSet.has(studentId)) return true;
  }
  return false;
};

const getStudentGroupKeys = (item = {}) => {
  const rawGroups = Array.isArray(item.group)
    ? item.group.join(',')
    : String(item.group || '');
  const groups = rawGroups
    .split(/\s*[,+/;&]\s*/)
    .map((value) => value.trim())
    .filter(Boolean);
  const context = [
    String(item.semestr || '').trim(),
    normalizeStudyMode(item.tryb),
    normalizePlanSpecialization(item.specjalnosc),
  ];
  return [...new Set(groups.map((group) => JSON.stringify([...context, group])))];
};

const shareStudentSchedule = (first, second) => {
  if (haveCommonStudents(first?.students, second?.students)) return true;
  const firstGroups = new Set(getStudentGroupKeys(first));
  return getStudentGroupKeys(second).some((group) => firstGroups.has(group));
};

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

const haveOverlappingOccurrences = (left, right) => {
  const leftDateStart = getDateOnlyTimestamp(left?.data_rozpoczecia);
  const leftDateEnd = getDateOnlyTimestamp(left?.data_zakonczenia);
  const rightDateStart = getDateOnlyTimestamp(right?.data_rozpoczecia);
  const rightDateEnd = getDateOnlyTimestamp(right?.data_zakonczenia);
  if (Math.max(leftDateStart ?? Number.NEGATIVE_INFINITY, rightDateStart ?? Number.NEGATIVE_INFINITY)
    > Math.min(leftDateEnd ?? Number.POSITIVE_INFINITY, rightDateEnd ?? Number.POSITIVE_INFINITY)) {
    return false;
  }

  const getWeekPattern = (item) => {
    const start = Number(item?.tydzien_od);
    const end = Number(item?.tydzien_do);
    return {
      start: Number.isInteger(start) && start > 0 ? start : 1,
      end: Number.isInteger(end) && end > 0 ? end : Number.POSITIVE_INFINITY,
      interval: item?.cykl_tygodniowy === 'co_2_tygodnie' ? 2 : 1,
    };
  };
  const leftWeeks = getWeekPattern(left);
  const rightWeeks = getWeekPattern(right);
  const firstSharedWeek = Math.max(leftWeeks.start, rightWeeks.start);
  const lastSharedWeek = Math.min(leftWeeks.end, rightWeeks.end);
  if (firstSharedWeek > lastSharedWeek) return false;

  const checkThrough = Math.min(lastSharedWeek, firstSharedWeek + 1);
  for (let week = firstSharedWeek; week <= checkThrough; week += 1) {
    if ((week - leftWeeks.start) % leftWeeks.interval === 0
      && (week - rightWeeks.start) % rightWeeks.interval === 0) return true;
  }
  return false;
};

const isLectureType = (item) => /wykład/i.test(item.type || '');
const isPracticalType = (item) => /ćwic|cwic|lab|proj|sem/i.test(item.type || '');
const areLectureAndPractical = (first, second) => (
  (isLectureType(first) && isPracticalType(second))
  || (isPracticalType(first) && isLectureType(second))
);
const areComplementaryPracticalClasses = (left, right) => {
  if (!isPracticalType(left) || !isPracticalType(right)) return false;
  if (left.subjectId == null || String(left.subjectId) !== String(right.subjectId)) return false;
  if (String(left.type || '').trim().toLowerCase() !== String(right.type || '').trim().toLowerCase()) return false;
  if (['semestr', 'tryb', 'specjalnosc'].some((key) => (
    String(left[key] ?? '').trim() !== String(right[key] ?? '').trim()
  ))) return false;

  const leftStart = getDateOnlyTimestamp(left.data_rozpoczecia);
  const leftEnd = getDateOnlyTimestamp(left.data_zakonczenia);
  const rightStart = getDateOnlyTimestamp(right.data_rozpoczecia);
  const rightEnd = getDateOnlyTimestamp(right.data_zakonczenia);
  const haveDatePeriods = (leftStart != null || leftEnd != null)
    && (rightStart != null || rightEnd != null);
  const nonOverlappingDatePeriods = haveDatePeriods
    && Math.max(leftStart ?? Number.NEGATIVE_INFINITY, rightStart ?? Number.NEGATIVE_INFINITY)
      > Math.min(leftEnd ?? Number.POSITIVE_INFINITY, rightEnd ?? Number.POSITIVE_INFINITY);
  const haveWeekPeriods = (item) => item.tydzien_od != null || item.tydzien_do != null;
  const complementaryWeekPeriods = haveWeekPeriods(left)
    && haveWeekPeriods(right)
    && !haveOverlappingOccurrences(left, right);

  return nonOverlappingDatePeriods || complementaryWeekPeriods;
};
const hasAssignedGroup = (item) => {
  if (Array.isArray(item?.group)) {
    return item.group.some((group) => String(group || '').trim() !== '');
  }
  return String(item?.group || '').trim() !== '';
};
const getPracticalGroupingPairs = (items = []) => {
  const pairs = [];
  for (let firstIndex = 0; firstIndex < items.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < items.length; secondIndex += 1) {
      const first = items[firstIndex];
      const second = items[secondIndex];
      if (areComplementaryPracticalClasses(first, second)) {
        pairs.push({ firstId: first.id, secondId: second.id });
      }
    }
  }
  return pairs;
};
const isLectureLaboratoryType = (item) => {
  const type = String(item?.type || '').trim().toLowerCase();
  const hasLecture = type.includes('wyklad') || type.includes('wykład') || type.includes('lecture');
  const hasLaboratory = type.includes('lab') || type.includes('laboratorium') || type.includes('prac') || type.includes('cwic') || type.includes('ćwic');
  return hasLecture && hasLaboratory;
};
const getCurrentAcademicYear = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-11
  // Rok akademicki zaczyna się w październiku (miesiąc 9)
  if (month >= 9) {
    return `${year}/${year + 1}`;
  }
  return `${year - 1}/${year}`;
};

const normalizeStudyMode = (value) => {
  const normalized = String(value || '').trim().toUpperCase();
  if (normalized === 'NST' || normalized === 'NSTAC') return 'NSTAC';
  return 'STAC';
};

const getPlannerEquivalentSemesters = (value) => {
  const rawSemesters = Array.isArray(value)
    ? value.map((item) => String(item || '').trim()).filter(Boolean)
    : getSemesterNumbers(value);

  const equivalentSemesters = new Set(rawSemesters.filter(Boolean));
  rawSemesters.forEach((semester) => {
    if (semester === '3') {
      equivalentSemesters.add('5');
      equivalentSemesters.add('6');
    }
    if (semester === '4') {
      equivalentSemesters.add('7');
    }
  });

  return Array.from(equivalentSemesters);
};

const getBestLecturerAvailability = (lecturerId, item, availabilityByLecturerId, preferences = {}) => {
  if (!lecturerId || !availabilityByLecturerId || !availabilityByLecturerId[lecturerId]) {
    return null;
  }

  const allAvailabilitiesForLecturer = availabilityByLecturerId[lecturerId];
  const itemSemesters = getPlannerEquivalentSemesters(item.semestr).map(String);
  const itemMode = normalizeStudyMode(item.tryb);
  const itemSpec = String(item.specjalnosc || '').trim();
  const annualAvailability = allAvailabilitiesForLecturer[`ALL|${itemMode}|`];
  if (annualAvailability) return annualAvailability;
  const annualSpecializedAvailability = itemSpec
    ? allAvailabilitiesForLecturer[`ALL|${itemMode}|${itemSpec}`]
    : null;
  if (annualSpecializedAvailability) return annualSpecializedAvailability;
  const selectedSemesters = Array.isArray(preferences?.selectedSemesters)
    ? preferences.selectedSemesters.map(String).filter(Boolean)
    : [];

  const prioritizedSemesters = [
    ...new Set([
      ...selectedSemesters.filter((sem) => itemSemesters.includes(sem)),
      ...itemSemesters,
    ]),
  ];

  for (const sem of prioritizedSemesters) {
    const keyWithSpec = `${sem}|${itemMode}|${itemSpec}`;
    if (allAvailabilitiesForLecturer[keyWithSpec]) {
      return allAvailabilitiesForLecturer[keyWithSpec];
    }
  }

  if (itemSpec) {
    for (const sem of prioritizedSemesters) {
      const keyWithoutSpec = `${sem}|${itemMode}|`;
      if (allAvailabilitiesForLecturer[keyWithoutSpec]) {
        return allAvailabilitiesForLecturer[keyWithoutSpec];
      }
    }
  }

  return null;
};

const hasUsableLecturerAvailability = (lecturerId, item, availabilityByLecturerId, preferences = {}) => {
  const availability = getBestLecturerAvailability(lecturerId, item, availabilityByLecturerId, preferences);
  if (!availability) return false;

  return Object.keys(availability.slots || {}).length > 0
    || Object.values(availability.segmentRanges || {}).some((ranges) => Array.isArray(ranges) && ranges.length > 0);
};

const matchesCourseFilter = (row = {}, filters = []) => {
  if (!Array.isArray(filters) || filters.length === 0) {
    return true;
  }

  const rowSemesters = getPlannerEquivalentSemesters(row.semestr);
  const rowMode = normalizeStudyMode(row.tryb);
  const rowSpec = String(row.specjalnosc || '').trim();

  return filters.some((filter) => {
    const filterSemesters = Array.isArray(filter.semestrs)
      ? filter.semestrs.map(String).filter(Boolean)
      : [String(filter.semestr || '').trim()].filter(Boolean);

    const filterMode = normalizeStudyMode(filter.tryb);
    const filterSpec = String(filter.specjalnosc || '').trim();

    if (filterMode && rowMode && filterMode !== rowMode) {
      return false;
    }

    if (filterSemesters.length > 0 && rowSemesters.length > 0) {
      if (!rowSemesters.some((sem) => filterSemesters.includes(sem))) {
        return false;
      }
    }

    if (filterSpec) {
      if (rowSpec === '') return true; // Przedmioty ogólne zawsze pasują.

      const filterSpecsSet = new Set(filterSpec.split('+').map(s => s.trim()));
      const rowSpecsSet = new Set(rowSpec.split('+').map(s => s.trim()));

      // Przedmiot pasuje, jeśli wszystkie jego specjalizacje zawierają się w specjalizacjach filtra.
      // Np. filtr 'ASiSK+M3D' pasuje do przedmiotu 'ASiSK', ale filtr 'ASiSK' nie pasuje do 'ASiSK+M3D'.
      return [...rowSpecsSet].every(spec => filterSpecsSet.has(spec));
    }

    return true;
  });
};

const toSafeInteger = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numberValue = Number(value);
  return Number.isInteger(numberValue) ? numberValue : null;
};

const getLogicalItemKey = (item) => {
  if (item?.subjectId == null && String(item?.name || '').trim() === '') return null;
  const normalizedGroup = Array.isArray(item?.group)
    ? [...item.group].sort().join('|')
    : String(item?.group || '');

  return JSON.stringify({
    subjectId: item?.subjectId ?? null,
    name: item?.name ?? '',
    type: item?.type ?? '',
    lecturerId: item?.lecturerId ?? null,
    duration: item?.duration ?? null,
    data_rozpoczecia: item?.data_rozpoczecia ?? null,
    data_zakonczenia: item?.data_zakonczenia ?? null,
    tydzien_od: item?.tydzien_od ?? null,
    tydzien_do: item?.tydzien_do ?? null,
    cykl_tygodniowy: item?.cykl_tygodniowy ?? 'co_tydzien',
    semestr: item?.semestr ?? '',
    tryb: item?.tryb ?? '',
    specjalnosc: item?.specjalnosc ?? '',
    group: normalizedGroup,
  });
};

const deduplicateItems = (items = []) => {
  const seen = new Set();
  const uniqueItems = [];

  for (const item of items) {
    const key = getLogicalItemKey(item);
    if (key == null) {
      uniqueItems.push(item);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueItems.push(item);
  }

  return uniqueItems;
};

const deduplicateAssignments = (assignments = []) => {
  const seen = new Set();
  const uniqueAssignments = [];

  for (const assignment of assignments) {
    const key = JSON.stringify({
      sourceId: assignment?.sourceId ?? assignment?.courseId ?? null,
      lecturerId: assignment?.lecturerId ?? null,
      subjectId: assignment?.subjectId ?? null,
      name: assignment?.name ?? '',
      type: assignment?.type ?? '',
      semestr: assignment?.semestr ?? '',
      tryb: assignment?.tryb ?? '',
      specjalnosc: assignment?.specjalnosc ?? '',
      duration: assignment?.duration ?? null,
      data_rozpoczecia: assignment?.data_rozpoczecia ?? null,
      data_zakonczenia: assignment?.data_zakonczenia ?? null,
      tydzien_od: assignment?.tydzien_od ?? null,
      tydzien_do: assignment?.tydzien_do ?? null,
      cykl_tygodniowy: assignment?.cykl_tygodniowy ?? 'co_tydzien',
      day: assignment?.day ?? '',
      start: assignment?.start ?? null,
      roomId: assignment?.roomId ?? null,
      group: Array.isArray(assignment?.group)
        ? [...assignment.group].sort().join('|')
        : String(assignment?.group || ''),
    });

    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueAssignments.push(assignment);
  }

  return uniqueAssignments;
};

const isLecturerAvailable = (lecturerId, item, day, start, duration, availabilityByLecturerId, preferences = {}) => {
  if (!hasUsableLecturerAvailability(lecturerId, item, availabilityByLecturerId, preferences)) {
    return true; // Empty or missing availability means the lecturer did not report hours.
  }

  const availability = getBestLecturerAvailability(lecturerId, item, availabilityByLecturerId, preferences);

  const slots = availability.slots || {};
  const itemEnd = start + duration;

  const segmentRanges = availability.rawSegmentRanges?.[day]
    || availability.segmentRanges?.[day]
    || [];
  if (segmentRanges.length > 0) {
    return segmentRanges.some((segment) => start >= segment.start && itemEnd <= segment.end);
  }

  for (let current = start; current < itemEnd; current += 15) {
    const slotKey = `${day}|${current}`;
    if (slots[slotKey] !== true) return false;
  }

  return true;
};

const isDifferentLecturerSameAvailability = (placed, assignment, availabilityByLecturerId) => {
  if (!availabilityByLecturerId) return false;
  if (placed.lecturerId == null || assignment.lecturerId == null) return false;
  if (placed.lecturerId === assignment.lecturerId) return false;
  if (placed.day !== assignment.day) return false;

  const getAvailabilityData = (lecturerId) => {
    const byId = availabilityByLecturerId[lecturerId];
    if (!byId) return { slotSet: new Set(), segmentRanges: [] };

    const slotSet = new Set();
    const segmentRanges = [];
    for (const entry of Object.values(byId)) {
      if (!entry) continue;
      if (entry.slots) {
        for (const key of Object.keys(entry.slots)) {
          const [day, time] = String(key).split('|');
          if (day === placed.day && entry.slots[key] === true) {
            slotSet.add(Number(time));
          }
        }
      }
      if (Array.isArray(entry.segmentRanges?.[placed.day])) {
        segmentRanges.push(...entry.segmentRanges[placed.day]);
      }
    }

    return { slotSet, segmentRanges };
  };

  const placedAvailability = getAvailabilityData(placed.lecturerId);
  const assignmentAvailability = getAvailabilityData(assignment.lecturerId);

  const hasSharedDaySlot = [...placedAvailability.slotSet].some((slot) => assignmentAvailability.slotSet.has(slot));
  const hasSharedSegment = placedAvailability.segmentRanges.some((segment) =>
    assignmentAvailability.segmentRanges.some((otherSegment) => {
      const overlapStart = Math.max(segment.start, otherSegment.start);
      const overlapEnd = Math.min(segment.end, otherSegment.end);
      return overlapEnd > overlapStart;
    })
  );

  return hasSharedDaySlot || hasSharedSegment;
};

const getAssignmentsByDay = (plan = []) => {
  const byDay = new Map();
  for (const item of plan) {
    if (!item || !item.day) continue;
    if (!byDay.has(item.day)) {
      byDay.set(item.day, []);
    }
    byDay.get(item.day).push(item);
  }
  return byDay;
};

const scorePlacement = (assignment, currentPlan, preferences, dayUsage, morningStartHourUsage, availabilityByLecturerId, assignmentsByDay = null) => {
  const currentMode = preferences?.studyMode === 'NSTAC' ? 'NSTAC' : 'STAC';
  const sameDayAssignments = (assignmentsByDay?.get(assignment.day) || getAssignmentsByDay(currentPlan).get(assignment.day) || [])
    .filter((placed) => assignment.lecturerId != null
      && String(placed.lecturerId) === String(assignment.lecturerId)
      && haveOverlappingOccurrences(placed, assignment));
  let score = 0;

  const groupedPartner = currentPlan.find((placed) => (
    placed.day === assignment.day
    && placed.start === assignment.start
    && areComplementaryPracticalClasses(placed, assignment)
  ));
  if (groupedPartner) {
    score += 150000;
    if (groupedPartner.roomId === assignment.roomId) score += 10000;
  }

  // Reguła: Silnie preferuj umieszczanie pierwszych zajęć w pojedynczym, ciągłym
  // bloku dostępności wykładowcy na samym jego początku. To zapobiega rozpoczynaniu
  // zajęć np. o 8:15, gdy wykładowca jest dostępny od 8:00, a slot jest wolny.
  // Zastosowanie bardzo wysokiej punktacji zamiast twardego ograniczenia zapobiega
  // sytuacji, w której zajęcia stają się niemożliwe do umieszczenia, jeśli początek
  // bloku jest zablokowany z innego powodu (np. konflikt sali lub studenta).
  if (assignment.lecturerId != null && availabilityByLecturerId?.[assignment.lecturerId]) {
    const availability = getBestLecturerAvailability(assignment.lecturerId, assignment, availabilityByLecturerId, preferences);
    const daySegmentRanges = availability?.segmentRanges?.[assignment.day] || [];

    if (daySegmentRanges.length === 1) {
      const segment = daySegmentRanges[0];
      const isFirstInSegment = !currentPlan.some(p =>
        p.lecturerId === assignment.lecturerId &&
        p.day === assignment.day &&
        haveOverlappingOccurrences(p, assignment) &&
        p.start >= segment.start &&
        (p.start + p.duration) <= segment.end
      );

      if (isFirstInSegment) {
        score -= Math.abs(assignment.start - segment.start) * 150; // Duża kara za każdą minutę oddalenia od początku.
      }
    }
  }

  if (Array.isArray(preferences?.preferredLecturerDays) && preferences.preferredLecturerDays.includes(assignment.day)) {
    score += 30;
  }

  const hourIndex = assignment.start / 60;
  score += (24 - hourIndex) * (normalizePreferenceWeight(preferences?.latePreference) / 100);
  score -= getPreferredTimeRangePenalty(
    assignment.start,
    preferences?.preferredTimeRange
  ) * 5;
  score += (5 - (dayUsage?.[assignment.day] || 0)) * (normalizePreferenceWeight(preferences?.spreadPreference) / 100);

  if (assignment.preferredStart != null) {
    // Zwiększona kara za odchylenie od preferowanej godziny rozpoczęcia.
    score -= Math.abs(assignment.start - assignment.preferredStart) * 120;
  }

  if (availabilityByLecturerId && assignment.lecturerId != null) {
    const availability = getBestLecturerAvailability(assignment.lecturerId, assignment, availabilityByLecturerId, preferences);
    const daySegmentRanges = availability?.segmentRanges?.[assignment.day] || [];
    if (daySegmentRanges.length > 0) {
      const earliestSegmentStart = daySegmentRanges.reduce((minStart, segment) => Math.min(minStart, segment.start), Number.POSITIVE_INFINITY);
      if (Number.isFinite(earliestSegmentStart) && assignment.start > earliestSegmentStart) {
        const delayMinutes = assignment.start - earliestSegmentStart;
        score -= delayMinutes * 180; // Kara za niepotrzebne opóźnianie zajęcia w obrębie segmentu dostępności.
      }
    }
  }

  // Kara za "okienka" - puste przestrzenie między zajęciami.
  // To zniechęca do tworzenia niepotrzebnych przerw i promuje zwarte bloki.
  const breakMinutes = 15; // Standardowa przerwa między zajęciami
  const badGapsBefore = calculateBadGaps(sameDayAssignments, breakMinutes);
  const badGapsAfter = calculateBadGaps([...sameDayAssignments, assignment], breakMinutes);
  const windowPreference = normalizePreferenceWeight(preferences?.windowPreference);
  if (windowPreference > 0) {
    // Zmniejszono mnożnik kary za "okienka", aby inne reguły (np. `samePeriod`) miały większe znaczenie.
    score -= (badGapsAfter - badGapsBefore) * (windowPreference * 5);
  }

  if (preferences?.studyMode === 'STAC' && morningStartHourUsage) {
    const startHour = Math.floor(assignment.start / 60);
    if (Object.prototype.hasOwnProperty.call(morningStartHourUsage, startHour)) {
      // Zmniejszona kara za koncentrowanie się wielu zajęć o tej samej godzinie.
      // Oryginalna wartość (×100) była zbyt surowa i powodowała brak miejsc.
      const morningPenalty = Number(preferences?.morningPenalty) || 10;
      score -= morningStartHourUsage[startHour] * morningPenalty;
    }
  }

  if (availabilityByLecturerId && assignment.lecturerId != null) {
    const itemSemesters = getPlannerEquivalentSemesters(assignment.semestr).map(String);
    const itemMode = normalizeStudyMode(assignment.tryb);
    const itemSpec = String(assignment.specjalnosc || '').trim();
    const selectedSemesters = Array.isArray(preferences?.selectedSemesters)
      ? preferences.selectedSemesters.map(String).filter(Boolean)
      : [];

    const prioritizedSemesters = [
      ...new Set([
        ...selectedSemesters.filter((sem) => itemSemesters.includes(sem)),
        ...itemSemesters,
      ]),
    ];

    for (const sem of prioritizedSemesters) {
      let availability = availabilityByLecturerId[assignment.lecturerId]?.[`${sem}|${itemMode}|${itemSpec}`];
      if (!availability && itemSpec) {
        availability = availabilityByLecturerId[assignment.lecturerId]?.[`${sem}|${itemMode}|`];
      }

      const daySegmentRanges = availability?.segmentRanges?.[assignment.day] || [];
      if (daySegmentRanges.length > 0) {
        const isLecture = isLectureType(assignment);
        const isLab = /lab/i.test(assignment.type || '');
        let specificRuleApplied = false;

        for (const segment of daySegmentRanges) {
          if (assignment.start >= segment.start && (assignment.start + assignment.duration) <= segment.end) {
            // Reguła 1: Wykłady (45 min) na początku segmentu.
            if (isLecture) {
              if (assignment.start === segment.start) {
                score += 5000;
              } else {
                score -= 5000;
              }
              specificRuleApplied = true;
              break; // Zastosowano regułę, wyjdź z pętli po segmentach.
            }
            // Reguła 2: Długie laboratoria (90-135 min) na końcu segmentu.
            else if (isLab && assignment.duration >= 90 && assignment.duration <= 135) {
              if (assignment.start + assignment.duration === segment.end) {
                score += 950; // Duży bonus za umieszczenie na końcu.
              } else {
                score -= 800; // Duża kara za umieszczenie w innym miejscu.
              }
              specificRuleApplied = true;
              break; // Zastosowano regułę, wyjdź z pętli po segmentach.
            }
          }
        }

        // Ogólna reguła, jeśli nie zastosowano żadnej specyficznej.
        if (!specificRuleApplied) {
          const daySegmentStarts = availability?.segmentStarts?.[assignment.day];
          if (daySegmentStarts && daySegmentStarts.has(assignment.start)) {
            score += 500; // Ogólny bonus za rozpoczynanie na początku segmentu.
          }
        }
        break; // Zastosuj reguły tylko dla pierwszego pasującego semestru z dostępnością.
      }
    }
  }

  // Prefer placing assignments that belong to the same lecturer and share the same
  // active period (data_rozpoczecia/data_zakonczenia) next to each other.
  // This biases the solver to keep period-bound classes adjacent on the same day.
  const parsePeriod = (val) => {
    try {
      if (!val) return null;
      const d = new Date(val);
      return Number.isFinite(d.getTime()) ? d.getTime() : null;
    } catch {
      return null;
    }
  };

  const normalizeGroupSet = (groupValue) => {
    if (groupValue == null) return new Set();
    const raw = Array.isArray(groupValue) ? groupValue.join(',') : String(groupValue);
    const items = raw.split(/\s*[,+/;&]\s*/);
    return new Set(items.map((value) => String(value || '').trim()).filter(Boolean));
  };

  const haveCommonGroup = (a, b) => {
    const aSet = normalizeGroupSet(a);
    const bSet = normalizeGroupSet(b);
    for (const value of aSet) {
      if (bSet.has(value)) return true;
    }
    return false;
  };

  for (const placed of currentPlan) {
    if (!placed) continue;
    if (placed.day !== assignment.day) continue;
    const sameLecturerSlot = placed.lecturerId != null
      && assignment.lecturerId != null
      && String(placed.lecturerId) === String(assignment.lecturerId);
    if (!haveOverlappingOccurrences(placed, assignment)
      && !sameLecturerSlot
      && !isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId)) continue;

    const placedStartMs = parsePeriod(placed.data_rozpoczecia);
    const placedEndMs = parsePeriod(placed.data_zakonczenia);
    const assignStartMs = parsePeriod(assignment.data_rozpoczecia);
    const assignEndMs = parsePeriod(assignment.data_zakonczenia);

    const samePeriod = placedStartMs != null && placedEndMs != null && assignStartMs != null && assignEndMs != null
      && !(placedEndMs < assignStartMs || assignEndMs < placedStartMs);

    const placedEnd = placed.start + placed.duration;
    const assignmentEnd = assignment.start + assignment.duration;
    const gapAfter = assignment.start - placedEnd;
    const gapBefore = placed.start - assignmentEnd;
    const exactAdjacent = gapAfter === 0 || gapBefore === 0;
    const shortGap = (gapAfter > 0 && gapAfter <= 15) || (gapBefore > 0 && gapBefore <= 15);

    if (!exactAdjacent && !shortGap) continue; // Rozważaj tylko sąsiadujące lub z krótką przerwą elementy od tego miejsca.

    // Reguła: Dwa różne typy zajęć z okresami, od różnych wykładowców,
    // ale z tą samą dostępnością, powinny stać obok siebie.
    const hasPeriods = (item) => item.data_rozpoczecia != null && item.data_zakonczenia != null;
    const areDifferentTypes = (placed, assignment) => placed.type !== assignment.type;

    if (
      placed.lecturerId != null && assignment.lecturerId != null && placed.lecturerId !== assignment.lecturerId &&
      hasPeriods(placed) && hasPeriods(assignment) &&
      areDifferentTypes(placed, assignment) &&
      isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId)
    ) {
      if (exactAdjacent) {
        score += 10000; // Bardzo silny bonus za dokładne sąsiedztwo
      } else if (shortGap) {
        score += 9500; // Silny bonus za krótką przerwę
      }
      continue; // Zastosowano tę regułę, przejdź do następnego elementu
    }


    // Reguła: Zajęcia typu "wykład/laboratorium" dla tego samego przedmiotu powinny być obok siebie.
    // To jest silniejszy priorytet, ponieważ często reprezentują one jedną, podzieloną całość.
    const isWykLab = (item) => (item.type || '').trim().toLowerCase() === 'wykład/laboratorium';
    const sameSubject = placed.subjectId != null && placed.subjectId === assignment.subjectId;

    if (isWykLab(placed) && isWykLab(assignment) && sameSubject) {
      if (exactAdjacent) {
        score += 20000;
      } else if (shortGap) {
        score += 19500; // Nieco mniejszy bonus za przerwę, ale wciąż ogromny.
      }
      continue; // Zastosowano regułę, przejdź do następnego.
    }

    // Reguła: jeśli różni wykładowcy mają tę samą dostępność dla tego samego slotu,
    // preferuj ustawienie ich zajęć obok siebie, ale tylko gdy nie są to konflikty
    // zasobów ani gdy nie istnieje silniejszy powód do innego rozmieszczenia.
    const sameAvailability = isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId);
    if (sameAvailability && (exactAdjacent || shortGap)) {
      if (exactAdjacent) {
        score += 2000;
      } else if (shortGap) {
        score += 1800;
      }
    }

    // Classes from different active periods but the same reported availability
    // should be packed next to each other as one continuous teaching segment.
    const differentPeriodSameAvailability = sameAvailability && !samePeriod;
    if (differentPeriodSameAvailability && (exactAdjacent || shortGap)) {
      score += exactAdjacent ? 50000 : 48000;
      continue;
    }

    const sameLecturer = placed.lecturerId != null && placed.lecturerId === assignment.lecturerId;
    const commonStudents = haveCommonStudents(placed.students, assignment.students);
    const commonGroup = haveCommonGroup(placed.group, assignment.group);
    const sameLecturerSameSegment = sameLecturer && isInSameAvailabilitySegment(placed, assignment, availabilityByLecturerId);
    const sameLecturerSamePeriodSegment = sameLecturer && samePeriod && currentMode === 'STAC' && isInSameAvailabilitySegment(placed, assignment, availabilityByLecturerId);
    const differentPeriodSameSegment = !samePeriod && (
      sameLecturerSameSegment ||
      sameAvailability ||
      sameLecturer
    );

    if (differentPeriodSameSegment && (exactAdjacent || shortGap)) {
      score += exactAdjacent ? 100000 : 98000;
      continue;
    }

    const sharedAvailabilityBlock = ((sameLecturer && sameLecturerSameSegment) || isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId))
      && (exactAdjacent || shortGap)
      && !samePeriod;

    if (sharedAvailabilityBlock) {
      if (exactAdjacent) score += 70000;
      else if (shortGap) score += 68000;
      continue;
    }

    if (sameLecturerSameSegment && (exactAdjacent || shortGap) && !samePeriod) {
      if (exactAdjacent) score += 61000;
      else if (shortGap) score += 59500;
      continue;
    }

    if (samePeriod) {
      if (sameLecturerSamePeriodSegment) {
        const gap = gapAfter >= 0 ? gapAfter : gapBefore;
        if (gap === 15) score += 3000;
        else if (gap === 0) score -= 2000;
        else score -= Math.abs(gap - 15) * 60;
        continue;
      }

      if (sameLecturer) {
        if (exactAdjacent) score += 65200; // Było 15200 + 50000
        else if (shortGap) score += 63800; // Było 14800 + 49000
      } else if (commonStudents || commonGroup) {
        if (exactAdjacent) score += 58200; // Było 13200 + 45000
        else if (shortGap) score += 56800; // Było 12800 + 44000
      } else {
        // Jeśli zajęcia są z tego samego okresu, ale dla różnych wykładowców i grup,
        // wciąż powinny być silnie grupowane, niezależnie od typu.
        if (exactAdjacent) score += 49200; // Było 9200 + 40000
        else if (shortGap) score += 47800; // Było 8800 + 39000
      }
      continue;
    }

    if (commonStudents || commonGroup) {
      // Dla tej samej grupy studentów, preferowane jest umieszczenie zajęć bezpośrednio obok siebie.
      // Zwiększono bonus, aby był on głównym czynnikiem promującym zwarte bloki dla studentów.
      if (exactAdjacent) {
        score += 38500; // Było 8500 + 30000
      } else if (shortGap) {
        score += 37000; // Było 8000 + 29000
      }
      continue;
    }

    // Reguła: Jeśli dwa zajęcia tego samego wykładowcy znajdują się w tym samym ciągłym
    // segmencie jego dostępności, przerwa między nimi powinna wynosić dokładnie 15 minut.
    // Ta reguła powinna być stosowana tylko, jeśli nie ma priorytetu samePeriod.
    if (sameLecturer) {
      const availability = getBestLecturerAvailability(assignment.lecturerId, assignment, availabilityByLecturerId, preferences);
      if (availability) {
        const daySegmentRanges = availability.segmentRanges?.[assignment.day] || [];
        let inSameSegment = false;
        for (const segment of daySegmentRanges) {
          const placedInSegment = placed.start >= segment.start && (placed.start + placed.duration) <= segment.end;
          const assignmentInSegment = assignment.start >= segment.start && (assignment.start + assignment.duration) <= segment.end;
          if (placedInSegment && assignmentInSegment) {
            inSameSegment = true;
            break;
          }
        }

        if (inSameSegment) {
          const gap = gapAfter >= 0 ? gapAfter : gapBefore; // Zakładając brak overlapu, jeden będzie dodatni (przerwa)
          if (gap === 15) {
            score += 3000; // Bardzo silny bonus za preferowaną 15-minutową przerwę.
          } else if (gap === 0) {
            score -= 2000; // Duża kara za brak przerwy wewnątrz segmentu.
          } else {
            score -= Math.abs(gap - 15) * 60; // Zwiększona kara proporcjonalna do odchylenia od 15 minut.
          }
          // Usunięto 'continue', aby umożliwić zastosowanie kolejnych, ważniejszych reguł (np. commonGroup).
        }
      }
    }

    // Bonus: different lecturers who both declared availability for the same slot
    // should be placed next to each other when possible.
    const differentLecturerSameAvailability = (exactAdjacent || shortGap)
      && isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId);

    if (differentLecturerSameAvailability) {
      // Zmniejszono bonus, aby nie konkurował z silniejszymi regułami jak `samePeriod` czy `commonGroup`.
      // Zwiększono bonus, aby silniej promować grupowanie różnych zajęć, w tym typu wykład/laboratorium.
      score += exactAdjacent ? 8000 : 7500;
    }
  }

  return score;
};

const isInSameAvailabilitySegment = (placed, assignment, availabilityByLecturerId) => {
  if (!placed || !assignment) return false;
  if (placed.lecturerId == null || assignment.lecturerId == null || placed.lecturerId !== assignment.lecturerId) return false;
  if (placed.day !== assignment.day) return false;

  const lecturerAvailability = availabilityByLecturerId?.[assignment.lecturerId];
  if (!lecturerAvailability) return false;

  for (const availability of Object.values(lecturerAvailability)) {
    if (!availability || !availability.segmentRanges) continue;

    const dayRanges = availability.segmentRanges[assignment.day] || [];
    for (const segment of dayRanges) {
      const placedInSegment = placed.start >= segment.start && (placed.start + placed.duration) <= segment.end;
      const assignmentInSegment = assignment.start >= segment.start && (assignment.start + assignment.duration) <= segment.end;
      if (placedInSegment && assignmentInSegment) {
        return true;
      }
    }
  }

  return false;
};

const canPlace = (assignment, currentPlan, availabilityByLecturerId = {}, preferences = {}, assignmentsByDay = null) => {
  const currentMode = preferences?.studyMode === 'NSTAC' ? 'NSTAC' : 'STAC';
  const breakMinutes = 15;
  const sameDayAssignments = (assignmentsByDay?.get(assignment.day) || getAssignmentsByDay(currentPlan).get(assignment.day) || [])
    .filter((placed) => haveOverlappingOccurrences(placed, assignment));
  const maxWindowMinutes = Number(preferences?.maxWindowMinutes);
  if (Number.isFinite(maxWindowMinutes)
    && maxWindowMinutes >= 0) {
    const studentAssignments = sameDayAssignments
      .filter((placed) => shareStudentSchedule(placed, assignment))
      .concat(assignment)
      .sort((left, right) => left.start - right.start);
    for (let index = 1; index < studentAssignments.length; index += 1) {
      const gap = studentAssignments[index].start
        - (studentAssignments[index - 1].start + studentAssignments[index - 1].duration);
      if (gap > maxWindowMinutes) return false;
    }
  }
  const assignmentCourseId = assignment.sourceId ?? assignment.courseId;
  const externalLecturerConflict = (preferences?.existingPlanAssignments || []).some((placed) => {
    if (placed.lecturerId == null || assignment.lecturerId == null
      || String(placed.lecturerId) !== String(assignment.lecturerId)
      || (placed.courseId != null && assignmentCourseId != null
        && String(placed.courseId) === String(assignmentCourseId))
      || placed.day !== assignment.day
      || !haveOverlappingOccurrences(placed, assignment)) {
      return false;
    }

    const assignmentEnd = assignment.start + assignment.duration;
    const overlaps = Math.max(placed.start, assignment.start) < Math.min(placed.end, assignmentEnd);
    if (overlaps) return true;

    const availability = getBestLecturerAvailability(
      assignment.lecturerId,
      assignment,
      availabilityByLecturerId,
      preferences
    );
    const inSameSegment = (availability?.segmentRanges?.[assignment.day] || []).some((segment) => (
      assignment.start >= segment.start
      && assignmentEnd <= segment.end
      && placed.start >= segment.start
      && placed.end <= segment.end
    ));
    const gap = assignment.start >= placed.end
      ? assignment.start - placed.end
      : placed.start >= assignmentEnd
        ? placed.start - assignmentEnd
        : -1;
    return inSameSegment && gap >= 0 && gap < breakMinutes;
  });
  if (externalLecturerConflict) return false;

  for (const placed of sameDayAssignments) {

    const placedEnd = placed.start + placed.duration;
    const assignmentEnd = assignment.start + assignment.duration;
    const overlap = Math.max(placed.start, assignment.start) < Math.min(placedEnd, assignmentEnd);
    if (overlap && areLectureAndPractical(placed, assignment)) return false;
    // Without group data, treat the class as sharing an unknown student group.
    if (overlap && !hasAssignedGroup(assignment)) {
      return false;
    }
    const tooClose = (assignment.start >= placedEnd && assignment.start < placedEnd + breakMinutes) ||
      (placed.start >= assignmentEnd && placed.start < assignmentEnd + breakMinutes);

    // Allow adjacency (no conflict) when two classes are from the same lecturer
    // and belong to the same period (data_rozpoczecia/data_zakonczenia).
    const sameLecturer = placed.lecturerId != null && placed.lecturerId === assignment.lecturerId;
    const parsePeriod = (val) => {
      try {
        if (!val) return null;
        const d = new Date(val);
        return Number.isFinite(d.getTime()) ? d.getTime() : null;
      } catch {
        return null;
      }
    };
    const placedStartMs = parsePeriod(placed.data_rozpoczecia);
    const placedEndMs = parsePeriod(placed.data_zakonczenia);
    const assignStartMs = parsePeriod(assignment.data_rozpoczecia);
    const assignEndMs = parsePeriod(assignment.data_zakonczenia);
    const samePeriod = placedStartMs != null && placedEndMs != null && assignStartMs != null && assignEndMs != null
      && !(placedEndMs < assignStartMs || assignEndMs < placedStartMs);

    const commonGroup = (() => {
      const normalizeGroupSet = (groupValue) => {
        if (groupValue == null) return new Set();
        const raw = Array.isArray(groupValue) ? groupValue.join(',') : String(groupValue);
        const items = raw.split(/\s*[,+/;&]\s*/);
        return new Set(items.map((value) => String(value || '').trim()).filter(Boolean));
      };

      const aSet = normalizeGroupSet(placed.group);
      const bSet = normalizeGroupSet(assignment.group);
      for (const value of aSet) {
        if (bSet.has(value)) return true;
      }
      return false;
    })();

    const commonStudents = (() => {
      if (!placed.students || !assignment.students || !(placed.students instanceof Set) || !(assignment.students instanceof Set)) {
        return false;
      }
      const [smallerSet, largerSet] = placed.students.size < assignment.students.size
        ? [placed.students, assignment.students]
        : [assignment.students, placed.students];
      for (const studentId of smallerSet) {
        if (largerSet.has(studentId)) return true;
      }
      return false;
    })();

    // A lecturer can never conduct two overlapping classes, regardless of
    // period, availability segment, group, or class type.
    if (overlap && commonGroup) {
      return false;
    }
    if (overlap && sameLecturer) {
      return false;
    }

    const exactAdjacent = assignment.start === placedEnd || placed.start === assignmentEnd;
    const gapAfter = assignment.start - placedEnd;
    const gapBefore = placed.start - assignmentEnd;
    const shortGap = (gapAfter > 0 && gapAfter <= breakMinutes) || (gapBefore > 0 && gapBefore <= breakMinutes);
    const sameLecturerSameSegment = sameLecturer && isInSameAvailabilitySegment(placed, assignment, availabilityByLecturerId);
    const sameLecturerSamePeriodSegment = sameLecturer && samePeriod && currentMode === 'STAC' && isInSameAvailabilitySegment(placed, assignment, availabilityByLecturerId);
    const insufficientSegmentBreak = sameLecturerSameSegment
      && ((gapAfter >= 0 && gapAfter < breakMinutes) || (gapBefore >= 0 && gapBefore < breakMinutes));
    if (insufficientSegmentBreak) return false;

    const sameStartSameAvailabilityBlock = placed.day === assignment.day
      && placed.start === assignment.start
      && !samePeriod
      && ((sameLecturer && sameLecturerSameSegment) || (placed.lecturerId != null && assignment.lecturerId != null && placed.lecturerId !== assignment.lecturerId && isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId)));

    if (sameLecturerSamePeriodSegment && exactAdjacent) {
      return false;
    }

    if (sameStartSameAvailabilityBlock) {
      return false;
    }

    // If two different lecturers reported the same availability, allow their classes
    // to stand directly next to each other or with a short standard break.
    const differentLecturerSameAvailability = (exactAdjacent || shortGap)
      && isDifferentLecturerSameAvailability(placed, assignment, availabilityByLecturerId);
    const lectureLabPairPlacement = (exactAdjacent || shortGap)
      && isLectureLaboratoryType(placed)
      && isLectureLaboratoryType(assignment)
      && (sameLecturer || samePeriod || commonGroup || commonStudents || differentLecturerSameAvailability);

    const sameSubjectPairPlacement = (exactAdjacent || shortGap)
      && placed.subjectId != null
      && assignment.subjectId != null
      && placed.subjectId === assignment.subjectId;

    const allowAdjacent = ((exactAdjacent && !sameLecturerSamePeriodSegment) || shortGap)
      && (commonGroup || commonStudents || samePeriod || sameLecturerSameSegment || sameSubjectPairPlacement || (sameLecturer && samePeriod) || differentLecturerSameAvailability || lectureLabPairPlacement);
    const closeButNotAdjacent = tooClose && !exactAdjacent;
    const timeConflict = overlap || (closeButNotAdjacent && !allowAdjacent);

    if (timeConflict) {
      // Jeśli występuje konflikt czasowy, sprawdzamy, czy zasoby (wykładowca, sala, studenci) są współdzielone.
      // Jeśli nie są, zajęcia mogą odbywać się w tym samym czasie.

      // Konflikt wykładowcy
      if (placed.lecturerId != null && placed.lecturerId === assignment.lecturerId) {
        return false;
      }

      // Konflikt sali
      if (placed.roomId != null && placed.roomId === assignment.roomId) {
        return false;
      }

      // Konflikt studentów
      if (haveCommonStudents(placed.students, assignment.students)) {
        return false;
      }

      // Konflikt na poziomie semestru (wykład ogólny vs inne zajęcia)
      const assignmentSemesters = getPlannerEquivalentSemesters(assignment.semestr);
      const placedSemesters = getPlannerEquivalentSemesters(placed.semestr);
      const semestersIntersection = placedSemesters.filter(s => assignmentSemesters.includes(s));

      if (semestersIntersection.length > 0) {
        const assignmentIsGeneralLecture = isLectureType(assignment) && (!assignment.specjalnosc || String(assignment.specjalnosc).trim() === '');
        const placedIsGeneralLecture = isLectureType(placed) && (!placed.specjalnosc || String(placed.specjalnosc).trim() === '');
        if (assignmentIsGeneralLecture || placedIsGeneralLecture) {
          return false;
        }
      }
    }
  }

  return true;
};

const calculatePreferenceStats = (plan = [], items = [], preferences = {}) => {
  const stats = { ok: 0, total: 0 };

  if (preferences.preferredTimeRange) {
    stats.total += plan.length;
    stats.ok += plan.filter((assignment) => getPreferredTimeRangePenalty(
      assignment.start,
      preferences.preferredTimeRange
    ) === 0).length;
  }

  if (Array.isArray(preferences.preferredLecturerDays) && preferences.preferredLecturerDays.length > 0) {
    stats.total += plan.length;
    stats.ok += plan.filter((assignment) => preferences.preferredLecturerDays.includes(assignment.day)).length;
  }

  (items || []).forEach((item) => {
    if (item.preferredStart == null) return;
    stats.total += 1;
    const placedAssignment = plan.find((assignment) => assignment.courseId === item.id);
    if (placedAssignment && placedAssignment.start === item.preferredStart) {
      stats.ok += 1;
    }
  });

  if (preferences.lecturerPreferences && preferences.timeAndDayToSlotId) {
    plan.forEach((assignment) => {
      const lecturerPrefs = preferences.lecturerPreferences[assignment.lecturerId];
      const daySlots = preferences.timeAndDayToSlotId[assignment.day];
      const slotId = daySlots?.[assignment.start];
      if (!lecturerPrefs || slotId == null) return;

      stats.total += 1;
      if ((Number(lecturerPrefs[slotId]) || 0) === 0) {
        stats.ok += 1;
      }
    });
  }

  if (preferences.availabilityByLecturerId) {
    plan.forEach((assignment) => {
      if (!hasUsableLecturerAvailability(
        assignment.lecturerId,
        assignment,
        preferences.availabilityByLecturerId,
        preferences
      )) return;

      stats.total += 1;
      if (isLecturerAvailable(
        assignment.lecturerId,
        assignment,
        assignment.day,
        assignment.start,
        assignment.duration,
        preferences.availabilityByLecturerId,
        preferences
      )) {
        stats.ok += 1;
      }
    });
  }

  return stats;
};

const calculatePlanStats = (plan, items, preferences) => {
  const softRules = {
    lateEnabled: Number(preferences?.latePreference) > 0,
    windowsEnabled: Number(preferences?.windowPreference) > 0,
    studyMode: preferences?.studyMode || 'STAC',
    maxWindowMinutes: preferences?.maxWindowMinutes,
    preferredTimeRange: preferences?.preferredTimeRange || null,
  };
  const softStats = calculateSoftConstraintStats(plan, softRules);

  // 1. Oblicz całkowitą liczbę zapisów studentów na zajęcia, które miały być zaplanowane.
  let totalStudentAssignments = 0;
  (items || []).forEach(item => {
    if (item.students && item.students.size > 0) {
      totalStudentAssignments += item.students.size;
    }
  });

  // 2. Jeśli nie ma żadnych zapisów studentów, użyj prostej metryki (liczba zaplanowanych zajęć).
  if (totalStudentAssignments === 0) {
    const scheduledCount = (plan || []).length;
    const totalItems = (items || []).length;
    const courseIds = new Set((items || []).map((item) => item.id));
    const scheduledCourseIds = new Set((plan || []).map((assignment) => assignment.courseId));
    const hardCourses = {
      ok: [...courseIds].filter((courseId) => scheduledCourseIds.has(courseId)).length,
      total: courseIds.size,
    };
    const stats = {
      hard: { ok: scheduledCount, total: totalItems },
      hardCourses,
      ...softStats,
      softRules,
      prefs: calculatePreferenceStats(plan, items, preferences),
      studentConflicts: { count: 0, totalStudents: 0 },
    };
    const percentages = {
      hardOkPct: stats.hard.total > 0 ? Math.round((stats.hard.ok / stats.hard.total) * 100) : 100,
      preferredOkPct: stats.prefs.total > 0 ? Math.round((stats.prefs.ok / stats.prefs.total) * 100) : 100,
    };
    return { ...stats, ...percentages };
  }

  // 3. Jeśli są studenci, kontynuuj z logiką opartą na studentach.
  const allStudents = new Set();
  const studentSchedulesInPlan = {};
  (plan || []).forEach(assignment => {
    if (assignment.students) {
      assignment.students.forEach(studentId => {
        allStudents.add(studentId);
        if (!studentSchedulesInPlan[studentId]) {
          studentSchedulesInPlan[studentId] = [];
        }
        studentSchedulesInPlan[studentId].push(assignment);
      });
    }
  });

  // 4. Znajdź konflikty wewnątrz faktycznie zaplanowanych zajęć.
  const studentsWithConflicts = new Set();
  const conflictingStudentAssignments = new Set();
  const conflictingCourseIds = new Set();

  for (const studentId in studentSchedulesInPlan) {
    const schedule = studentSchedulesInPlan[studentId];
    if (schedule.length < 2) continue;

    for (let i = 0; i < schedule.length; i += 1) {
      for (let j = i + 1; j < schedule.length; j += 1) {
        const a1 = schedule[i];
        const a2 = schedule[j];

        if (a1.day !== a2.day) continue;

        const end1 = a1.start + a1.duration;
        const end2 = a2.start + a2.duration;
        if (Math.max(a1.start, a2.start) < Math.min(end1, end2)
          && haveOverlappingOccurrences(a1, a2)) {
          studentsWithConflicts.add(studentId);
          conflictingStudentAssignments.add(`${studentId}-${a1.courseId}`);
          conflictingStudentAssignments.add(`${studentId}-${a2.courseId}`);
          conflictingCourseIds.add(a1.courseId);
          conflictingCourseIds.add(a2.courseId);
        }
      }
    }
  }

  // 5. Oblicz liczbę zapisów studentów dla niezaplanowanych zajęć.
  const scheduledItemIds = new Set((plan || []).map(a => a.courseId));
  let unscheduledStudentAssignments = 0;
  (items || []).forEach(item => {
    if (!scheduledItemIds.has(item.id) && item.students) {
      unscheduledStudentAssignments += item.students.size;
    }
  });

  // 6. Oblicz ostateczne statystyki.
  const totalHardConflicts = conflictingStudentAssignments.size + unscheduledStudentAssignments;
  const hardOkCount = totalStudentAssignments - totalHardConflicts;
  const courseIds = new Set((items || []).map((item) => item.id));
  const scheduledCourseIds = new Set((plan || []).map((assignment) => assignment.courseId));
  const hardCourses = {
    ok: [...courseIds].filter((courseId) => (
      scheduledCourseIds.has(courseId) && !conflictingCourseIds.has(courseId)
    )).length,
    total: courseIds.size,
  };

      const stats = {
        hard: { ok: hardOkCount, total: totalStudentAssignments },
        hardStudentAssignments: { ok: hardOkCount, total: totalStudentAssignments },
        hardCourses,
        ...softStats,
        softRules,
        prefs: calculatePreferenceStats(plan, items, preferences),
        studentConflicts: { count: studentsWithConflicts.size, totalStudents: allStudents.size },
  };

  const percentages = {
      hardOkPct: stats.hard.total > 0 ? Math.round((stats.hard.ok / stats.hard.total) * 100) : 100,
      preferredOkPct: stats.prefs.total > 0 ? Math.round((stats.prefs.ok / stats.prefs.total) * 100) : 100,
  };

  return { ...stats, ...percentages };
};

const getSolverObjectiveValue = (optimization) => {
  const reportedValue = optimization?.solverObjectiveValue;
  if (reportedValue !== null
    && reportedValue !== undefined
    && reportedValue !== ''
    && Number.isFinite(Number(reportedValue))) {
    return Number(reportedValue);
  }

  const isUnmodifiedCpSatObjective = optimization?.algorithm === 'cp-sat'
    && optimization.objectiveValueSource == null;
  const objectiveValue = isUnmodifiedCpSatObjective ? optimization.objectiveValue : null;
  return objectiveValue !== null
    && objectiveValue !== undefined
    && objectiveValue !== ''
    && Number.isFinite(Number(objectiveValue))
    ? Number(objectiveValue)
    : null;
};

const buildSelectionResults = (
  allItems = [],
  dedupedPlan = [],
  bigUnscheduledItems = [],
  selectedSemesters = [],
  preferences = {},
  optimization = null,
  objectiveEvaluation = {}
) => {
  const results = {};
  let uniqueSemesterSelections = Array.isArray(selectedSemesters) ? [...new Set(selectedSemesters)] : [];

  const finalSelections = uniqueSemesterSelections;

  finalSelections.sort((a, b) => {
    const aIsGeneral = a.endsWith('|');
    const bIsGeneral = b.endsWith('|');
    if (aIsGeneral && !bIsGeneral) return -1;
    if (!aIsGeneral && bIsGeneral) return 1;
    return a.localeCompare(b);
  });

  const createPlanView = (label, items, plan, unscheduledItems, prefs) => {
    const selectionItemKeys = new Set(items.map((item) => item.id));
    const itemsById = new Map(items.map((item) => [item.id, item]));
    const hasStudentAssignments = items.some((item) => item.students?.size > 0);
    const selectionPlanPart = (plan || []).filter((assignment) => selectionItemKeys.has(assignment.courseId));
    const selectionUnscheduledPart = (unscheduledItems || [])
      .filter((item) => selectionItemKeys.has(item.id))
      .map((item) => {
        const sourceItem = itemsById.get(item.id);
        return {
          ...item,
          sourceId: item.originalId ?? item.sourceId ?? item.courseId,
          courseId: item.originalId ?? item.courseId ?? item.sourceId,
          semestr: sourceItem?.semestr ?? item.semestr,
          tryb: sourceItem?.tryb ?? item.tryb,
          specjalnosc: sourceItem?.specjalnosc ?? item.specjalnosc,
          hardConstraintWeight: hasStudentAssignments ? (sourceItem?.students?.size || 0) : 1,
        };
      });

    const columnWidths = {};
    const activeDays = new Set();
    const polishWeekdaysOrder = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
    if (selectionPlanPart.length > 0) {
      const dayClasses = {};
      selectionPlanPart.forEach(item => {
        const day = dayLabels[item.day] || item.day;
        if (!dayClasses[day]) {
          activeDays.add(day);
          dayClasses[day] = [];
        }
        dayClasses[day].push({ start: item.start, duration: item.duration });
      });

      Object.keys(dayClasses).forEach(day => {
        const classesOnDay = dayClasses[day].sort((a, b) => a.start - b.start);
        const slots = {};
        classesOnDay.forEach(c => {
          if (!slots[c.start]) slots[c.start] = 0;
          slots[c.start]++;
        });
        const maxHorizontal = Object.values(slots).reduce((max, count) => Math.max(max, count), 0);

        let maxVertical = 0;
        if (classesOnDay.length > 0) {
          maxVertical = 1;
          let currentVertical = 1;
          for (let i = 1; i < classesOnDay.length; i++) {
            const prev = classesOnDay[i - 1];
            const current = classesOnDay[i];
            const prevEnd = prev.start + prev.duration;
            if (current.start === prevEnd || current.start === prevEnd + 15) {
              currentVertical++;
            } else {
              currentVertical = 1;
            }
            maxVertical = Math.max(maxVertical, currentVertical);
          }
        }

        columnWidths[day] = (maxHorizontal >= 3 || maxVertical >= 3) ? 'wide' : 'normal';
      });
    }

    const stats = calculatePlanStats(selectionPlanPart, items, prefs);
    if (optimization?.objectiveValue != null
      && Number.isFinite(Number(optimization.unscheduledPenaltyPerLesson))) {
      const solverObjectiveValue = getSolverObjectiveValue(optimization);
      const objectiveBreakdown = calculateFallbackObjectiveBreakdown(
        selectionPlanPart,
        items,
        objectiveEvaluation.allowedDays || [],
        objectiveEvaluation.allowedSlotsByDay || {},
        prefs,
        objectiveEvaluation.availabilityByLecturerId || {},
        objectiveEvaluation.endMinutes,
        Number(optimization.unscheduledPenaltyPerLesson),
        selectionUnscheduledPart.length
      );
      const objectiveBreakdownDetails = calculateFallbackObjectiveBreakdownDetails(
        selectionPlanPart,
        items,
        objectiveEvaluation.allowedDays || [],
        objectiveEvaluation.allowedSlotsByDay || {},
        prefs,
        objectiveEvaluation.availabilityByLecturerId || {},
        objectiveEvaluation.endMinutes,
        selectionUnscheduledPart.length
      );
      stats.optimization = {
        ...optimization,
        ...(solverObjectiveValue != null && Number.isFinite(Number(solverObjectiveValue))
          ? {
            solverObjectiveValue: Number(solverObjectiveValue),
            solverObjectiveSource: 'cp-sat',
          }
          : {}),
        objectiveValue: objectiveBreakdown.total,
        objectiveValueSource: 'selection-plan-evaluation-including-unscheduled-penalty',
        objectiveBreakdown,
        objectiveBreakdownDetails,
        objectiveBreakdownSource: 'selection-plan-evaluation',
        unscheduledLessons: selectionUnscheduledPart.length,
        unscheduledPenalty: objectiveBreakdown.unscheduledPenalty,
      };
    } else if (optimization) {
      stats.optimization = optimization;
    }

    const planView = selectionPlanPart.map((assignment) => ({
      courseId: assignment.courseId,
      sourceId: assignment.sourceId ?? assignment.courseId,
      day: dayLabels[assignment.day] || assignment.day,
      time: `${formatTime(assignment.start)} - ${formatTime(assignment.start + assignment.duration)}`,
      name: assignment.name.length > 40 ? `${assignment.name.substring(0, 37)}...` : assignment.name,
      nameTitle: assignment.name,
      fullName: assignment.name,
      lecturer: assignment.lecturer,
      lecturerId: assignment.lecturerId,
      room: assignment.room,
      roomId: assignment.roomId,
      type: assignment.type,
      duration: formatDuration(assignment.duration),
      group: assignment.group,
      data_rozpoczecia: assignment.data_rozpoczecia,
      data_zakonczenia: assignment.data_zakonczenia,
      tydzien_od: assignment.tydzien_od,
      tydzien_do: assignment.tydzien_do,
      cykl_tygodniowy: assignment.cykl_tygodniowy,
      specjalnosc: assignment.specjalnosc,
    }));

    results[label] = {
      plan: planView,
      unscheduled: selectionUnscheduledPart,
      stats,
      columnWidths,
      activeDays: [...activeDays].sort((a, b) => polishWeekdaysOrder.indexOf(a) - polishWeekdaysOrder.indexOf(b)),
    };
  };

  const selectionsBySemMode = new Map();
  for (const selection of finalSelections) {
      const [sem, mode] = selection.split('|');
      const key = `${sem}|${mode || 'STAC'}`;
      if (!selectionsBySemMode.has(key)) {
          selectionsBySemMode.set(key, []);
      }
      selectionsBySemMode.get(key).push(selection);
  }

  const normalizeSpecSet = (specString) => {
      return new Set(String(specString || '').split('+').map((part) => part.trim()).filter(Boolean));
  };

  const getSelectionPredicate = (selection) => {
      const [semestrNum, tryb, specjalnosc] = selection.split('|');
      const selectionSemesters = getPlannerEquivalentSemesters(semestrNum);
      const filterSpec = String(specjalnosc || '').trim();
      const selectionMode = normalizeStudyMode(tryb || 'STAC');
      const filterSpecsSet = normalizeSpecSet(filterSpec);

      return (item) => {
          const itemSemesters = getPlannerEquivalentSemesters(item.semestr);
          if (!itemSemesters.some((num) => selectionSemesters.includes(num))) return false;

          const itemMode = normalizeStudyMode(item.tryb);
          if (itemMode !== selectionMode) return false;

          const itemSpec = String(item.specjalnosc || '').trim();
          if (!filterSpec) return true;
          if (!itemSpec) return true;

          const itemSpecsSet = normalizeSpecSet(itemSpec);
          return [...itemSpecsSet].every((spec) => filterSpecsSet.has(spec));
      };
  };

  for (const [groupKey, selectionsInGroup] of selectionsBySemMode.entries()) {
      const [groupSem, groupMode] = groupKey.split('|');
      const selectionMeta = selectionsInGroup.map((selection) => {
          const [,, specjalnosc] = selection.split('|');
          return {
              selection,
              specSet: normalizeSpecSet(specjalnosc),
              filterSpec: String(specjalnosc || '').trim(),
          };
      });

      const specSelections = selectionMeta.filter(({ specSet }) => specSet.size > 0);
      const selectionPreferences = { ...preferences, studyMode: groupMode };

      const createViewForSelection = (selection) => {
          const items = (allItems || []).filter(getSelectionPredicate(selection));
          const [, tryb, specjalnosc] = selection.split('|');
          const label = `${groupSem}|${specjalnosc || 'Ogólne'}|${tryb || 'STAC'}`;
          createPlanView(label, items, dedupedPlan, bigUnscheduledItems, selectionPreferences);
      };

      const generalSelection = selectionMeta.find(({ specSet }) => specSet.size === 0);
      const isSubset = (subset, superset) => {
          for (const value of subset) {
              if (!superset.has(value)) return false;
          }
          return true;
      };
      const hasSupersetRelation = specSelections.some((outer) =>
          specSelections.some((inner) => outer !== inner && isSubset(inner.specSet, outer.specSet))
      );

      if (specSelections.length === 0) {
          createViewForSelection(selectionsInGroup[0]);
      } else if (specSelections.length === 1 && generalSelection) {
          createViewForSelection(specSelections[0].selection);
      } else if (!hasSupersetRelation && specSelections.length > 1) {
          const combinedSpecSet = new Set();
          specSelections.forEach(({ specSet }) => specSet.forEach((part) => combinedSpecSet.add(part)));
          const specs = [...combinedSpecSet].sort().join('+');
          const label = `${groupSem}|${specs || 'Ogólne (połączone)'}|${groupMode}`;
          const combinedItems = new Map();
          selectionsInGroup.forEach((selection) => {
              const predicate = getSelectionPredicate(selection);
              (allItems || []).forEach((item) => {
                  if (!combinedItems.has(item.id) && predicate(item)) {
                      combinedItems.set(item.id, item);
                  }
              });
          });
          createPlanView(label, Array.from(combinedItems.values()), dedupedPlan, bigUnscheduledItems, selectionPreferences);
      } else {
          selectionMeta.forEach(({ selection }) => {
              if (selection === generalSelection?.selection && specSelections.length > 0) {
                  return;
              }
              createViewForSelection(selection);
          });
      }

      if (optimization?.objectiveValue != null
        && Number.isFinite(Number(optimization.unscheduledPenaltyPerLesson))) {
          const combinedItems = new Map();
          selectionsInGroup.forEach((selection) => {
              const predicate = getSelectionPredicate(selection);
              (allItems || []).forEach((item) => {
                  if (predicate(item)) combinedItems.set(item.id, item);
              });
          });
          const combinedItemIds = new Set(combinedItems.keys());
          const combinedPlan = (dedupedPlan || []).filter((assignment) => (
              combinedItemIds.has(assignment.courseId)
          ));
          const scheduledItemIds = new Set(combinedPlan.map((assignment) => assignment.courseId));
          const combinedUnscheduled = new Map();
          (bigUnscheduledItems || []).forEach((item) => {
              if (combinedItemIds.has(item.id) && !scheduledItemIds.has(item.id)) {
                  combinedUnscheduled.set(item.id, item);
              }
          });
          const combinedItemsList = Array.from(combinedItems.values());
          const combinedUnscheduledCount = combinedUnscheduled.size;
          const objectiveBreakdown = calculateFallbackObjectiveBreakdown(
              combinedPlan,
              combinedItemsList,
              objectiveEvaluation.allowedDays || [],
              objectiveEvaluation.allowedSlotsByDay || {},
              selectionPreferences,
              objectiveEvaluation.availabilityByLecturerId || {},
              objectiveEvaluation.endMinutes,
              Number(optimization.unscheduledPenaltyPerLesson),
              combinedUnscheduledCount
          );
          const objectiveBreakdownDetails = calculateFallbackObjectiveBreakdownDetails(
              combinedPlan,
              combinedItemsList,
              objectiveEvaluation.allowedDays || [],
              objectiveEvaluation.allowedSlotsByDay || {},
              selectionPreferences,
              objectiveEvaluation.availabilityByLecturerId || {},
              objectiveEvaluation.endMinutes,
              combinedUnscheduledCount
          );
          const combinedOptimization = {
              ...optimization,
              objectiveValue: objectiveBreakdown.total,
              objectiveValueSource: 'joint-selection-plan-evaluation-including-unscheduled-penalty',
              objectiveBreakdown,
              objectiveBreakdownDetails,
              objectiveBreakdownSource: 'joint-selection-plan-evaluation',
              objectiveScopeKey: groupKey,
              unscheduledLessons: combinedUnscheduledCount,
              unscheduledPenalty: objectiveBreakdown.unscheduledPenalty,
          };
          Object.entries(results).forEach(([label, result]) => {
              const [semester, , mode] = label.split('|');
              if (`${semester}|${normalizeStudyMode(mode)}` === groupKey) {
                  result.stats.combinedOptimization = combinedOptimization;
              }
          });
      }
  }
  return results;
};

const getDaySlots = (allowedSlotsByDay, day) => {
  if (Array.isArray(allowedSlotsByDay)) return allowedSlotsByDay;
  if (allowedSlotsByDay && Array.isArray(allowedSlotsByDay[day])) return allowedSlotsByDay[day];
  if (allowedSlotsByDay && allowedSlotsByDay[day]) return allowedSlotsByDay[day];
  return [];
};

const getCandidateStarts = (day, allowedSlotsByDay, endMinutes) => {
  const explicitSlots = getDaySlots(allowedSlotsByDay, day);
  const normalizedSlots = [...new Set((explicitSlots || [])
    .map((slot) => Number(slot))
    .filter((slot) => Number.isFinite(slot)))].sort((a, b) => a - b);

  if (normalizedSlots.length === 0) {
    const slots = [];
    for (let start = 0; start + 15 <= endMinutes; start += 15) {
      slots.push(start);
    }
    return slots;
  }

  const step = normalizedSlots.length > 1 ? normalizedSlots[1] - normalizedSlots[0] : null;
  const isDenseGrid = step === 15 && normalizedSlots.every((slot, index) => index === 0 || slot - normalizedSlots[index - 1] === step);

  if (!isDenseGrid) {
    return normalizedSlots;
  }

  const slots = new Set(normalizedSlots);
  const startBound = normalizedSlots[0] || 0;
  for (let start = startBound; start + 15 <= endMinutes; start += 15) {
    slots.add(start);
  }
  return [...slots].sort((a, b) => a - b);
};

const getEligibleRoomIds = (item, allowedRoomIds, roomCapacities = {}) => {
  const rooms = allowedRoomIds?.length ? allowedRoomIds : [null];
  const studentCount = item.students instanceof Set
    ? item.students.size
    : Math.max(0, Number(item.studentCount) || 0);

  return rooms
    .filter((roomId) => {
      if (item.roomId != null && item.roomId !== roomId) return false;
      if (roomId == null) return true;
      if (roomCapacities[roomId] == null) return true;
      const capacity = Number(roomCapacities[roomId]);
      return !Number.isFinite(capacity) || capacity < 0 || studentCount <= capacity;
    })
    .sort((left, right) => {
      if (left == null) return 1;
      if (right == null) return -1;
      const leftCapacity = roomCapacities[left] == null ? NaN : Number(roomCapacities[left]);
      const rightCapacity = roomCapacities[right] == null ? NaN : Number(roomCapacities[right]);
      const leftKnown = Number.isFinite(leftCapacity) && leftCapacity >= 0;
      const rightKnown = Number.isFinite(rightCapacity) && rightCapacity >= 0;
      if (leftKnown && rightKnown) return leftCapacity - rightCapacity;
      if (leftKnown) return -1;
      if (rightKnown) return 1;
      return 0;
    });
};

const diagnoseUnscheduledItem = (
    item,
    allowedDays,
    allowedSlotsByDay,
    availabilityByLecturerId,
    preferences,
    allowedRoomIds,
    roomCapacities,
    endMinutes
) => {
    if (!item) return ['Nie można ustalić ograniczeń dla tych zajęć.'];

    const reasons = [];
    if (!allowedRoomIds.length) {
      reasons.push('Brak sal dostępnych dla generatora.');
    }
    const eligibleRooms = getEligibleRoomIds(item, allowedRoomIds, roomCapacities);
    if (eligibleRooms.length === 0 && !reasons.some((reason) => reason.startsWith('Brak sal'))) {
      reasons.push('Brak sali spełniającej wymagania dotyczące wybranej sali lub liczby miejsc.');
    }

    const possibleStarts = allowedDays.flatMap((day) => (
      getCandidateStarts(day, allowedSlotsByDay, endMinutes)
        .filter((start) => start + item.duration <= endMinutes)
        .map((start) => ({ day, start }))
    ));
    if (possibleStarts.length === 0) {
      reasons.push('Brak terminu w wybranych dniach i godzinach, który mieści się w czasie trwania zajęć.');
    } else if (item.lecturerId != null
      && hasUsableLecturerAvailability(item.lecturerId, item, availabilityByLecturerId, preferences)
      && !possibleStarts.some(({ day, start }) => isLecturerAvailable(
        item.lecturerId,
        item,
        day,
        start,
        item.duration,
        availabilityByLecturerId,
        preferences
      ))) {
      reasons.push('Brak terminu zgodnego z zapisaną dostępnością prowadzącego.');
    }

    if (reasons.length === 0) {
      reasons.push('Pojedyncze ograniczenia dopuszczają termin, ale nie znaleziono wspólnego rozwiązania (np. przez kolizje prowadzącego, grupy lub sali).');
    }
    return reasons;
};

const summarizeUnscheduledReasons = (items) => {
    const counts = new Map();
    (items || []).forEach((item) => {
      (item.reasons || []).forEach((reason) => counts.set(reason, (counts.get(reason) || 0) + 1));
    });
    return [...counts.entries()].map(([reason, count]) => ({ reason, count }));
};

const getItemPlacementCapacity = (item, allowedDays, allowedSlotsByDay, preferences, availabilityByLecturerId = {}, allowedRoomIds = [], endMinutes, roomCapacities = {}) => {
  let capacity = 0;

  for (const day of allowedDays) {
    const daySlots = getCandidateStarts(day, allowedSlotsByDay, endMinutes);
    for (const start of daySlots) {
      if (start + item.duration > endMinutes) continue;
      if (!isLecturerAvailable(item.lecturerId, item, day, start, item.duration, availabilityByLecturerId)) continue;

      capacity += getEligibleRoomIds(item, allowedRoomIds, roomCapacities).length;
    }
  }

  return capacity;
};

const getCandidateStartsByDay = (allowedDays, allowedSlotsByDay, endMinutes) => Object.fromEntries(
  allowedDays.map((day) => [day, getCandidateStarts(day, allowedSlotsByDay, endMinutes)])
);

const getUsageStats = (plan, preferences) => {
  const dayUsage = Object.fromEntries(weekdays.map((day) => [day, 0]));
  const morningStartHourUsage = { 8: 0, 9: 0, 10: 0, 11: 0 };

  plan.forEach((assignment) => {
    dayUsage[assignment.day] += 1;
    if (preferences.studyMode === 'STAC') {
      const startHour = Math.floor(assignment.start / 60);
      if (Object.prototype.hasOwnProperty.call(morningStartHourUsage, startHour)) {
        morningStartHourUsage[startHour] += 1;
      }
    }
  });

  return { dayUsage, morningStartHourUsage };
};

const buildAssignment = (item, day, start, roomId, roomNamesMap) => ({
  courseId: item.id,
  sourceId: item.originalId ?? item.id,
  subjectId: item.subjectId,
  name: item.name,
  lecturer: item.lecturer,
  lecturerId: item.lecturerId,
  duration: item.duration,
  type: item.type,
  semestr: item.semestr,
  tryb: item.tryb,
  specjalnosc: item.specjalnosc,
  preferredStart: item.preferredStart,
  day,
  start,
  roomId,
  room: roomId != null ? (roomNamesMap[roomId]) || `Sala ${roomId}` : null,
  group: item.group,
  students: item.students,
  data_rozpoczecia: item.data_rozpoczecia,
  data_zakonczenia: item.data_zakonczenia,
  tydzien_od: item.tydzien_od,
  tydzien_do: item.tydzien_do,
  cykl_tygodniowy: item.cykl_tygodniowy,
});

const findPlacementAtSlot = (item, currentPlan, day, start, preferences, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, assignmentsByDay = null, roomCapacities = {}) => {
  if (start + item.duration > endMinutes) return null;
  if (!isLecturerAvailable(item.lecturerId, item, day, start, item.duration, availabilityByLecturerId)) return null;

  for (const roomId of getEligibleRoomIds(item, allowedRoomIds, roomCapacities)) {
    const assignment = buildAssignment(item, day, start, roomId, roomNamesMap);
    if (canPlace(assignment, currentPlan, availabilityByLecturerId, preferences, assignmentsByDay)) {
      return { assignment, score: 0 };
    }
  }

  return null;
};

const findBestPlacement = (item, currentPlan, preferences, allowedDays, allowedSlotsByDay, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, candidateStartsByDay = null, assignmentsByDay = null, roomCapacities = {}) => {
  const usage = getUsageStats(currentPlan, preferences);
  let best = null;

  for (const day of allowedDays) {
    const daySlots = candidateStartsByDay?.[day] || getCandidateStarts(day, allowedSlotsByDay, endMinutes);
    for (const start of daySlots) {
      const placement = findPlacementAtSlot(item, currentPlan, day, start, preferences, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, assignmentsByDay, roomCapacities);
      if (!placement) continue;

      const score = scorePlacement(placement.assignment, currentPlan, preferences, usage.dayUsage, usage.morningStartHourUsage, availabilityByLecturerId, assignmentsByDay);
      const shouldPreferEarlierPlacement = best
        && score === best.score
        && (weekdays.indexOf(placement.assignment.day) < weekdays.indexOf(best.assignment.day)
          || (placement.assignment.day === best.assignment.day
            && placement.assignment.start < best.assignment.start));
      if (!best || score > best.score || shouldPreferEarlierPlacement) {
        best = { ...placement, score };
      }
    }
  }

  return best;
};

const MAX_REPAIR_CANDIDATES = 12;

const getCandidatePlacements = (item, currentPlan, preferences, allowedDays, allowedSlotsByDay, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, candidateStartsByDay = null, assignmentsByDay = null, roomCapacities = {}) => {
  const usage = getUsageStats(currentPlan, preferences);
  const placements = [];

  for (const day of allowedDays) {
    const daySlots = candidateStartsByDay?.[day] || getCandidateStarts(day, allowedSlotsByDay, endMinutes);
    for (const start of daySlots) {
      const placement = findPlacementAtSlot(item, currentPlan, day, start, preferences, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, assignmentsByDay, roomCapacities);
      if (!placement) continue;

      const score = scorePlacement(placement.assignment, currentPlan, preferences, usage.dayUsage, usage.morningStartHourUsage, availabilityByLecturerId, assignmentsByDay);
      placements.push({ ...placement, score });
    }
  }

  placements.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.assignment.day !== b.assignment.day) return weekdays.indexOf(a.assignment.day) - weekdays.indexOf(b.assignment.day);
    return a.assignment.start - b.assignment.start;
  });

  return placements.slice(0, MAX_REPAIR_CANDIDATES);
};

const tryBacktrackingSolve = (orderedItems, preferences, allowedDays, allowedSlotsByDay, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, initialPlan = [], candidateStartsByDay = null, roomCapacities = {}) => {
  const maxNodes = 3000;
  let nodesVisited = 0;
  const assignmentsByDay = getAssignmentsByDay(initialPlan);

  const search = (index, currentPlan) => {
    if (nodesVisited >= maxNodes) return null;
    nodesVisited += 1;

    if (index >= orderedItems.length) {
      return currentPlan;
    }

    const item = orderedItems[index];
    const placements = getCandidatePlacements(item, currentPlan, preferences, allowedDays, allowedSlotsByDay, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, candidateStartsByDay, assignmentsByDay, roomCapacities);

    if (placements.length === 0) {
      return null;
    }

    for (const placement of placements) {
      const nextPlan = [...currentPlan, placement.assignment];
      assignmentsByDay.get(placement.assignment.day).push(placement.assignment);
      const resolved = search(index + 1, nextPlan);
      if (resolved) return resolved;
      assignmentsByDay.get(placement.assignment.day).pop();
    }

    return null;
  };

  return search(0, [...initialPlan]);
};

const solveSchedule = (items, allowedDays, allowedSlotsByDay, preferences, availabilityByLecturerId = {}, allowedRoomIds = [], roomNamesMap = {}, endMinutes, roomCapacities = {}) => {
  const plan = [];
  const unscheduled = [];
  const uniqueItems = deduplicateItems(items || []);
  const candidateStartsByDay = getCandidateStartsByDay(allowedDays, allowedSlotsByDay, endMinutes);
  const assignmentsByDay = new Map(allowedDays.map((day) => [day, []]));
  const lectureWithAvailabilityPriority = (item) => {
    if (!isLectureType(item) || item.lecturerId == null) return 0;
    const availability = getBestLecturerAvailability(item.lecturerId, item, availabilityByLecturerId, preferences);
    return Object.values(availability?.segmentRanges || {}).some((ranges) => ranges.length > 0) ? 1 : 0;
  };
  const capacityByItemId = new Map(uniqueItems.map((item) => [
    item.id,
    getItemPlacementCapacity(item, allowedDays, candidateStartsByDay, preferences, availabilityByLecturerId, allowedRoomIds, endMinutes, roomCapacities),
  ]));

  const orderedItems = [...uniqueItems].sort((a, b) => {
    const lecturePriorityDifference = lectureWithAvailabilityPriority(b) - lectureWithAvailabilityPriority(a);
    if (lecturePriorityDifference !== 0) return lecturePriorityDifference;

    const capacityA = capacityByItemId.get(a.id) || 0;
    const capacityB = capacityByItemId.get(b.id) || 0;

    if (capacityA !== capacityB) return capacityA - capacityB;

    // Priorytet dla grupowania przedmiotów, które należą do tego samego bloku.
    // To pomaga algorytmowi zachłannemu, przetwarzając powiązane elementy po kolei,
    // co daje szansę na zadziałanie bonusów za sąsiedztwo.
    const getBlockKey = (item) => {
      if (!item.data_rozpoczecia && !item.data_zakonczenia) return null;
      const lecturer = item.lecturerId || '';
      return `${item.data_rozpoczecia}|${item.data_zakonczenia}|${lecturer}`;
    };

    const blockKeyA = getBlockKey(a);
    const blockKeyB = getBlockKey(b);

    if (blockKeyA && blockKeyB) {
      if (blockKeyA !== blockKeyB) return blockKeyA.localeCompare(blockKeyB);
    } else if (blockKeyA) { return -1; } else if (blockKeyB) { return 1; }
    // Koniec logiki grupowania

    if (b.duration !== a.duration) return b.duration - a.duration;
    return (a.name || '').localeCompare(b.name || '');
  });

  const placedIds = new Set();
  for (const item of orderedItems) {
    const placement = findBestPlacement(item, plan, preferences, allowedDays, allowedSlotsByDay, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, candidateStartsByDay, assignmentsByDay, roomCapacities);
    if (placement) {
      plan.push(placement.assignment);
      assignmentsByDay.get(placement.assignment.day).push(placement.assignment);
      placedIds.add(item.id);
    }
  }

  const scheduledIds = new Set(plan.map((assignment) => assignment.courseId));
  const unscheduledItems = orderedItems.filter((item) => !scheduledIds.has(item.id));
  unscheduledItems.forEach((item) => {
    unscheduled.push({ id: item.id, name: item.name, type: item.type, lecturer: item.lecturer });
  });

  if (unscheduledItems.length > 0 && unscheduledItems.length <= 20) {
    const repairPlan = tryBacktrackingSolve(unscheduledItems, preferences, allowedDays, allowedSlotsByDay, availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, [...plan], candidateStartsByDay, roomCapacities);
    if (repairPlan && repairPlan.length >= plan.length) {
      const repairedAssignments = repairPlan.filter((assignment) => assignment != null);
      const repairedIds = new Set(repairedAssignments.map((assignment) => assignment.courseId));
      const repairedUnscheduled = orderedItems.filter((item) => !repairedIds.has(item.id));

      if (repairedUnscheduled.length < unscheduledItems.length) {
        plan.splice(0, plan.length, ...repairedAssignments);
        assignmentsByDay.clear();
        repairedAssignments.forEach((assignment) => {
          if (!assignmentsByDay.has(assignment.day)) assignmentsByDay.set(assignment.day, []);
          assignmentsByDay.get(assignment.day).push(assignment);
        });
        unscheduled.splice(0, unscheduled.length, ...repairedUnscheduled.map((item) => ({ id: item.id, name: item.name, type: item.type, lecturer: item.lecturer })));
        placedIds.clear();
        repairedAssignments.forEach((assignment) => placedIds.add(assignment.courseId));
      }
    }
  }

  plan.sort((a, b) => weekdays.indexOf(a.day) - weekdays.indexOf(b.day) || a.start - b.start);
  return { plan: deduplicateAssignments(plan), unscheduled };
};

const solveScheduleWithCpSat = (items, allowedDays, allowedSlotsByDay, preferences, availabilityByLecturerId = {}, allowedRoomIds = [], roomNamesMap = {}, endMinutes, roomCapacities = {}, heuristicPlan = []) => runCpSatExclusively(async () => {
  const { buildAndSolve } = await import('../routes/src/solver.js');
  const slots = [];
  let slotId = 1;

  for (const day of allowedDays) {
    for (const start of getCandidateStarts(day, allowedSlotsByDay, endMinutes)) {
      if (start + 15 > endMinutes) continue;
      slots.push({
        id: slotId++, dayOfWeek: day,
        startTime: formatTime(start), endTime: formatTime(start + 15),
      });
    }
  }

  const solverLecturerPreferences = {};
  for (const [lecturerId, lecturerPreferences] of Object.entries(preferences.lecturerPreferences || {})) {
    solverLecturerPreferences[lecturerId] = {};
    for (const slot of slots) {
      const start = parseTime(slot.startTime);
      const databaseSlotId = preferences.timeAndDayToSlotId?.[slot.dayOfWeek]?.[start];
      const preferenceSlotId = databaseSlotId ?? slot.id;
      if (lecturerPreferences[preferenceSlotId] != null) {
        solverLecturerPreferences[lecturerId][slot.id] = lecturerPreferences[preferenceSlotId];
      }
    }
  }

  const rooms = (allowedRoomIds || []).map((id) => ({
    id,
    name: roomNamesMap[id] || `Sala ${id}`,
    capacity: roomCapacities[id] ?? null,
  }));
  const slotIdByPlacement = new Map(slots.map((slot) => [
    `${slot.dayOfWeek}|${parseTime(slot.startTime)}`,
    slot.id,
  ]));
  const solutionHint = heuristicPlan.flatMap((assignment) => {
    const slotIdForAssignment = slotIdByPlacement.get(`${assignment.day}|${assignment.start}`);
    if (slotIdForAssignment == null || !rooms.some((room) => String(room.id) === String(assignment.roomId))) {
      return [];
    }
    return [{
      lessonId: assignment.courseId,
      slotId: slotIdForAssignment,
      roomId: assignment.roomId,
    }];
  });
  const solverItems = deduplicateItems(items || []).map((item) => ({
    id: item.id,
    przedmiot_id: item.subjectId,
    typ: item.type,
    wykladowca_id: item.lecturerId,
    grupa_id: hasAssignedGroup(item) ? (Array.isArray(item.group) ? item.group.join('|') : String(item.group)) : null,
    student_group_ids: getStudentGroupKeys(item),
    roomId: item.roomId,
    studentCount: item.students instanceof Set ? item.students.size : Math.max(0, Number(item.studentCount) || 0),
    student_ids: item.students instanceof Set
      ? [...item.students]
      : Array.isArray(item.students)
        ? item.students
        : [],
    durationMinutes: item.duration,
    tydzien_od: item.tydzien_od,
    tydzien_do: item.tydzien_do,
    cykl_tygodniowy: item.cykl_tygodniowy,
    data_rozpoczecia: item.data_rozpoczecia,
    data_zakonczenia: item.data_zakonczenia,
    preferredStart: item.preferredStart,
  }));
  const externalConflicts = [];
  for (const item of items || []) {
    const courseId = item.originalId ?? item.id;
    for (const booked of preferences.existingPlanAssignments || []) {
      if (item.lecturerId == null || booked.lecturerId == null
        || String(item.lecturerId) !== String(booked.lecturerId)
        || booked.courseId != null && String(booked.courseId) === String(courseId)
        || !haveOverlappingOccurrences(item, booked)) {
        continue;
      }
      externalConflicts.push({
        lessonId: item.id,
        day: booked.day,
        start: booked.start,
        end: booked.end,
        segments: getBestLecturerAvailability(
          item.lecturerId,
          item,
          availabilityByLecturerId,
          preferences
        )?.segmentRanges?.[booked.day] || [],
        minimumBreakMinutes: 15,
      });
    }
  }
  const itemByIdForOccurrences = new Map((items || []).map((item) => [item.id, item]));
  const groupingPairs = getPracticalGroupingPairs(items || []);

  const availability = {};
  const lecturerReportedSlots = new Map();
  Object.entries(availabilityByLecturerId || {}).forEach(([lecturerId, lecturerEntries]) => {
    const reportedSlots = new Set();
    Object.values(lecturerEntries || {}).forEach((entry) => {
      Object.keys(entry?.slots || {}).forEach((key) => {
        if (entry.slots[key] === true) reportedSlots.add(key);
      });
    });
    lecturerReportedSlots.set(Number(lecturerId), reportedSlots);
  });

  const adjacencyPairs = [];
  const minimumBreakPairs = [];
  const lessonsByLecturer = new Map();
  for (const item of solverItems) {
    if (item.wykladowca_id == null) continue;
    if (!lessonsByLecturer.has(item.wykladowca_id)) lessonsByLecturer.set(item.wykladowca_id, []);
    lessonsByLecturer.get(item.wykladowca_id).push(item);
  }
  for (const [lecturerId, lecturerItems] of lessonsByLecturer) {
    const reportedSlots = lecturerReportedSlots.get(Number(lecturerId)) || new Set();
    for (let firstIndex = 0; firstIndex < lecturerItems.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < lecturerItems.length; secondIndex += 1) {
        const first = lecturerItems[firstIndex];
        const second = lecturerItems[secondIndex];
        if (haveOverlappingOccurrences(itemByIdForOccurrences.get(first.id), itemByIdForOccurrences.get(second.id))) {
          const firstAvailability = getBestLecturerAvailability(
            first.wykladowca_id,
            itemByIdForOccurrences.get(first.id),
            availabilityByLecturerId,
            preferences
          );
          const secondAvailability = getBestLecturerAvailability(
            second.wykladowca_id,
            itemByIdForOccurrences.get(second.id),
            availabilityByLecturerId,
            preferences
          );
          const sharedSegmentsByDay = {};
          for (const [day, firstSegments] of Object.entries(firstAvailability?.segmentRanges || {})) {
            const secondSegments = secondAvailability?.segmentRanges?.[day] || [];
            const sharedSegments = firstSegments.flatMap((firstSegment) => secondSegments.flatMap((secondSegment) => {
              const start = Math.max(firstSegment.start, secondSegment.start);
              const end = Math.min(firstSegment.end, secondSegment.end);
              return end > start ? [{ start, end }] : [];
            }));
            if (sharedSegments.length > 0) sharedSegmentsByDay[day] = sharedSegments;
          }
          if (Object.keys(sharedSegmentsByDay).length > 0) {
            minimumBreakPairs.push({
              firstId: first.id,
              secondId: second.id,
              segmentsByDay: sharedSegmentsByDay,
              minutes: 15,
            });
          }

          if (reportedSlots.size > 0) {
            adjacencyPairs.push({
              firstId: first.id,
              secondId: second.id,
              bonus: 150000,
            });
          }
        }
      }
    }
  }

  solverItems.forEach((solverItem) => {
    const item = itemByIdForOccurrences.get(solverItem.id);
    if (!item || solverItem.wykladowca_id == null) return;
    availability[solverItem.wykladowca_id] ||= {};
    slots.forEach((slot) => {
      if (!isLecturerAvailable(solverItem.wykladowca_id, item, slot.dayOfWeek, parseTime(slot.startTime), item.duration, availabilityByLecturerId, preferences)) {
        availability[solverItem.wykladowca_id][slot.id] = false;
      }
    });
  });

  const solved = await buildAndSolve({
    zajecia: solverItems,
    slots,
    rooms,
    availability,
    preferences: solverLecturerPreferences,
    softConstraints: {
      preferredDays: preferences.preferredLecturerDays,
      latePreference: preferences.latePreference,
      preferredTimeRange: preferences.preferredTimeRange,
      maxWindowMinutes: preferences.maxWindowMinutes,
      windowPreference: preferences.windowPreference,
      spreadPreference: preferences.spreadPreference,
    },
    adjacencyPairs,
    groupingPairs,
    externalConflicts,
    solutionHint,
    minimumBreakPairs,
    maxTimeSeconds: Math.min(Math.max(Number(preferences.maxTimeSeconds) || 50, 1), 50),
  });
  const itemById = new Map((items || []).map((item) => [item.id, item]));
  const slotById = new Map(slots.map((slot) => [slot.id, slot]));
  const plan = solved.planEntries.map((entry) => {
    const item = itemById.get(entry.zajecia_id);
    const slot = slotById.get(entry.slot_id);
    if (!item || !slot) return null;
    return {
      courseId: item.id,
      sourceId: item.originalId ?? item.id,
      subjectId: item.subjectId,
      name: item.name,
      lecturer: item.lecturer,
      lecturerId: item.lecturerId,
      duration: item.duration,
      type: item.type,
      semestr: item.semestr,
      tryb: item.tryb,
      specjalnosc: item.specjalnosc,
      preferredStart: item.preferredStart,
      day: slot.dayOfWeek,
      start: parseTime(slot.startTime),
      roomId: entry.sala_id,
      room: roomNamesMap[entry.sala_id] || `Sala ${entry.sala_id}`,
      group: item.group,
      students: item.students,
      data_rozpoczecia: item.data_rozpoczecia,
      data_zakonczenia: item.data_zakonczenia,
      tydzien_od: item.tydzien_od,
      tydzien_do: item.tydzien_do,
      cykl_tygodniowy: item.cykl_tygodniowy,
    };
  }).filter(Boolean);
  const scheduledIds = new Set(plan.map((assignment) => assignment.courseId));
  const optimizationReport = JSON.parse(solved.report.zawartosc);
  const hasSolverBreakdown = isObjectiveBreakdownValid(
    optimizationReport.objectiveBreakdown,
    optimizationReport.objectiveValue
  );
  const objectiveBreakdown = ensureObjectiveBreakdown(
    optimizationReport,
    plan,
    items,
    allowedDays,
    allowedSlotsByDay,
    preferences,
    availabilityByLecturerId,
    endMinutes,
    optimizationReport.unscheduledPenaltyPerLesson
  );

  return {
    plan: deduplicateAssignments(plan),
    unscheduled: deduplicateItems(items || []).filter((item) => !scheduledIds.has(item.id)).map((item) => ({
      id: item.id, name: item.name, type: item.type, lecturer: item.lecturer,
    })),
    optimization: {
      algorithm: 'cp-sat',
      seededBy: solutionHint.length > 0 ? 'heuristic' : undefined,
      heuristicSeedAssignments: solutionHint.length,
      status: optimizationReport.status,
      objectiveValue: optimizationReport.objectiveValue,
      solverObjectiveValue: optimizationReport.solverObjectiveValue
        ?? optimizationReport.objectiveValue,
      solverObjectiveSource: optimizationReport.solverObjectiveSource ?? 'cp-sat',
      solverObjectiveBreakdown: optimizationReport.solverObjectiveBreakdown
        ?? (hasSolverBreakdown ? optimizationReport.objectiveBreakdown : null),
      unscheduledLessons: optimizationReport.unscheduledLessons,
      unscheduledPenalty: optimizationReport.unscheduledPenalty,
      unscheduledPenaltyPerLesson: optimizationReport.unscheduledPenaltyPerLesson,
      objectiveBreakdown,
      objectiveBreakdownSource: objectiveBreakdown
        ? (hasSolverBreakdown ? 'cp-sat' : 'schedule-evaluation')
        : null,
      solveTimeSeconds: optimizationReport.solveTimeSeconds,
    },
  };
});

const calculateFallbackObjectiveBreakdown = (
  plan,
  items,
  allowedDays,
  allowedSlotsByDay,
  preferences,
  availabilityByLecturerId,
  endMinutes,
  unscheduledPenaltyPerLesson,
  unscheduledLessonCount = null
) => {
  if (!Number.isFinite(unscheduledPenaltyPerLesson) || unscheduledPenaltyPerLesson < 0) {
    throw new Error('Nieprawidłowa kara za niezaplanowane zajęcia.');
  }
  if (unscheduledLessonCount != null
    && (!Number.isInteger(unscheduledLessonCount) || unscheduledLessonCount < 0)) {
    throw new Error('Nieprawidłowa liczba niezaplanowanych zajęć.');
  }

  const safePreferences = preferences || {};
  const uniqueItems = deduplicateItems(items || []);
  const itemById = new Map(uniqueItems.map((item) => [item.id, item]));
  const assignmentById = new Map((plan || []).map((assignment) => [assignment.courseId, assignment]));
  const slotByPlacement = new Map();
  let slotId = 1;

  for (const day of allowedDays) {
    for (const start of getCandidateStarts(day, allowedSlotsByDay, endMinutes)) {
      if (start + 15 > endMinutes) continue;
      const generatedSlotId = slotId++;
      const databaseSlotId = safePreferences.timeAndDayToSlotId?.[day]?.[start];
      slotByPlacement.set(`${day}|${start}`, databaseSlotId ?? generatedSlotId);
    }
  }

  const preferredDays = Array.isArray(safePreferences.preferredLecturerDays)
    ? safePreferences.preferredLecturerDays
    : [];
  const windowPreference = normalizePreferenceWeight(safePreferences.windowPreference);
  const latePreference = Number(safePreferences.latePreference) || 0;
  const preferredTimeRange = safePreferences.preferredTimeRange || null;
  const spreadPreference = normalizePreferenceWeight(safePreferences.spreadPreference);
  const breakdown = {
    lecturerPreferencePenalty: 0,
    preferredStartPenalty: 0,
    preferredDayPenalty: 0,
    lateHourPenalty: 0,
    windowGapPenalty: 0,
    spreadPenalty: 0,
    groupingBonus: 0,
    adjacencyBonus: 0,
    unscheduledPenalty: 0,
    total: 0,
  };

  for (const assignment of plan || []) {
    const item = itemById.get(assignment.courseId);
    const slotIdForAssignment = slotByPlacement.get(`${assignment.day}|${assignment.start}`);
    if (!item || slotIdForAssignment == null) continue;

    const lecturerPreferences = safePreferences.lecturerPreferences?.[item.lecturerId] || {};
    const lecturerPreferencePenalty = Number(lecturerPreferences[slotIdForAssignment]) || 0;
    let preferredStartPenalty = 0;
    let preferredDayPenalty = 0;
    let lateHourPenalty = getPreferredTimeRangePenalty(assignment.start, preferredTimeRange);
    if (item.preferredStart != null) {
      preferredStartPenalty = Math.abs(assignment.start - Number(item.preferredStart)) * 120;
    }
    if (preferredDays.length > 0 && !preferredDays.includes(assignment.day)) {
      preferredDayPenalty = 30;
    }
    if (latePreference > 0) {
      lateHourPenalty = Math.max(0, Math.round(((assignment.start - 8 * 60) * latePreference) / 60));
    }
    breakdown.lecturerPreferencePenalty += lecturerPreferencePenalty;
    breakdown.preferredStartPenalty += preferredStartPenalty;
    breakdown.preferredDayPenalty += preferredDayPenalty;
    breakdown.lateHourPenalty += lateHourPenalty;
  }

  for (const pair of getPracticalGroupingPairs(uniqueItems)) {
    const first = assignmentById.get(pair.firstId);
    const second = assignmentById.get(pair.secondId);
    if (first && second && first.roomId != null && second.roomId != null
      && first.day === second.day && first.start === second.start
      && String(first.roomId) === String(second.roomId)) {
      breakdown.groupingBonus -= 150000;
    }
  }

  const reportedSlotsByLecturer = new Map();
  Object.entries(availabilityByLecturerId || {}).forEach(([lecturerId, lecturerEntries]) => {
    const reportedSlots = new Set();
    Object.values(lecturerEntries || {}).forEach((entry) => {
      Object.keys(entry?.slots || {}).forEach((key) => {
        if (entry.slots[key] === true) reportedSlots.add(key);
      });
    });
    reportedSlotsByLecturer.set(Number(lecturerId), reportedSlots);
  });

  for (let firstIndex = 0; firstIndex < uniqueItems.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < uniqueItems.length; secondIndex += 1) {
      const firstItem = uniqueItems[firstIndex];
      const secondItem = uniqueItems[secondIndex];
      if (firstItem.lecturerId == null || secondItem.lecturerId == null) continue;

      const firstReportedSlots = reportedSlotsByLecturer.get(Number(firstItem.lecturerId)) || new Set();
      const secondReportedSlots = reportedSlotsByLecturer.get(Number(secondItem.lecturerId)) || new Set();
      if (![...firstReportedSlots].some((slotKey) => secondReportedSlots.has(slotKey))) continue;

      const first = assignmentById.get(firstItem.id);
      const second = assignmentById.get(secondItem.id);
      if (!first || !second || first.day !== second.day) continue;
      if (first.start + (Number(firstItem.duration) || 15) === second.start
        || second.start + (Number(secondItem.duration) || 15) === first.start) {
        breakdown.adjacencyBonus -= String(firstItem.lecturerId) === String(secondItem.lecturerId)
          ? 150000
          : 10000;
      }
    }
  }

  const unscheduledLessons = unscheduledLessonCount
    ?? uniqueItems.filter((item) => !assignmentById.has(item.id)).length;
  const assignmentsByLecturerAndDay = new Map();
  for (const assignment of plan || []) {
    const item = itemById.get(assignment.courseId);
    if (item?.lecturerId == null) continue;
    const key = `${item.lecturerId}|${assignment.day}`;
    if (!assignmentsByLecturerAndDay.has(key)) assignmentsByLecturerAndDay.set(key, []);
    assignmentsByLecturerAndDay.get(key).push({ assignment, item });
  }
  for (const lecturerAssignments of assignmentsByLecturerAndDay.values()) {
    lecturerAssignments.sort((left, right) => left.assignment.start - right.assignment.start);
    for (let firstIndex = 0; firstIndex < lecturerAssignments.length; firstIndex += 1) {
      const first = lecturerAssignments[firstIndex];
      const firstEnd = first.assignment.start + (Number(first.item.duration) || 15);
      for (let secondIndex = firstIndex + 1; secondIndex < lecturerAssignments.length; secondIndex += 1) {
        const second = lecturerAssignments[secondIndex];
        if (!haveOverlappingOccurrences(first.item, second.item)) continue;
        const gapMinutes = second.assignment.start - firstEnd;
        if (gapMinutes <= 15) continue;

        const hasInterveningLesson = lecturerAssignments.some((intervening, index) => {
          if (index === firstIndex || index === secondIndex
            || !haveOverlappingOccurrences(first.item, intervening.item)
            || !haveOverlappingOccurrences(second.item, intervening.item)) return false;
          const interveningStart = intervening.assignment.start;
          const interveningEnd = interveningStart + (Number(intervening.item.duration) || 15);
          return interveningStart < second.assignment.start && interveningEnd > firstEnd;
        });
        if (!hasInterveningLesson) {
          breakdown.windowGapPenalty += (gapMinutes - 15) * windowPreference * 5;
        }
      }
    }
  }

  const spreadDays = (allowedDays || []).filter((day) => (
    getCandidateStarts(day, allowedSlotsByDay, endMinutes).length > 0
  ));
  if (spreadDays.length > 1) {
    const dayCounts = new Map(spreadDays.map((day) => [day, 0]));
    (plan || []).forEach((assignment) => {
      if (dayCounts.has(assignment.day)) dayCounts.set(assignment.day, dayCounts.get(assignment.day) + 1);
    });
    const totalPlanned = [...dayCounts.values()].reduce((sum, count) => sum + count, 0);
    breakdown.spreadPenalty = [...dayCounts.values()].reduce(
      (sum, count) => sum + Math.abs(count * spreadDays.length - totalPlanned) * spreadPreference,
      0
    );
  }

  breakdown.unscheduledPenalty = unscheduledLessons * unscheduledPenaltyPerLesson;
  breakdown.total = breakdown.lecturerPreferencePenalty
    + breakdown.preferredStartPenalty
    + breakdown.preferredDayPenalty
    + breakdown.lateHourPenalty
    + breakdown.windowGapPenalty
    + breakdown.spreadPenalty
    + breakdown.groupingBonus
    + breakdown.adjacencyBonus
    + breakdown.unscheduledPenalty;

  return breakdown;
};

const calculateFallbackObjectiveBreakdownDetails = (
  plan,
  items,
  allowedDays,
  allowedSlotsByDay,
  preferences,
  availabilityByLecturerId,
  endMinutes,
  unscheduledLessonCount = null
) => {
  const safePreferences = preferences || {};
  const uniqueItems = deduplicateItems(items || []);
  const itemById = new Map(uniqueItems.map((item) => [item.id, item]));
  const assignmentById = new Map((plan || []).map((assignment) => [assignment.courseId, assignment]));
  const slotByPlacement = new Map();
  let slotId = 1;

  for (const day of allowedDays) {
    for (const start of getCandidateStarts(day, allowedSlotsByDay, endMinutes)) {
      if (start + 15 > endMinutes) continue;
      slotByPlacement.set(
        `${day}|${start}`,
        safePreferences.timeAndDayToSlotId?.[day]?.[start] ?? slotId
      );
      slotId += 1;
    }
  }

  const details = {
    lecturerPreferencePenalty: { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' },
    preferredStartPenalty: { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' },
    preferredDayPenalty: { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' },
    lateHourPenalty: { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' },
    windowGapPenalty: { eligibleCount: 0, appliedCount: 0, unit: 'przerw między zajęciami' },
    spreadPenalty: { eligibleCount: 0, appliedCount: 0, unit: 'dni z nierównym rozłożeniem zajęć' },
    groupingBonus: { eligibleCount: 0, appliedCount: 0, unit: 'par zajęć' },
    adjacencyBonus: { eligibleCount: 0, appliedCount: 0, unit: 'par zajęć' },
    unscheduledPenalty: { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' },
  };
  const preferredDays = Array.isArray(safePreferences.preferredLecturerDays)
    ? safePreferences.preferredLecturerDays
    : [];
  const latePreference = Number(safePreferences.latePreference) || 0;
  const preferredTimeRange = safePreferences.preferredTimeRange || null;

  for (const assignment of plan || []) {
    const item = itemById.get(assignment.courseId);
    if (!item) continue;

    const slotIdForAssignment = slotByPlacement.get(`${assignment.day}|${assignment.start}`);
    const lecturerPreferences = safePreferences.lecturerPreferences?.[item.lecturerId] || {};
    const rawLecturerPenalty = lecturerPreferences[slotIdForAssignment];
    const lecturerPenalty = Number(rawLecturerPenalty);
    if (slotIdForAssignment != null && rawLecturerPenalty != null && Number.isFinite(lecturerPenalty)) {
      details.lecturerPreferencePenalty.eligibleCount += 1;
      if (lecturerPenalty !== 0) details.lecturerPreferencePenalty.appliedCount += 1;
    }

    const preferredStart = Number(item.preferredStart);
    if (item.preferredStart != null && Number.isFinite(preferredStart)) {
      details.preferredStartPenalty.eligibleCount += 1;
      if (assignment.start !== preferredStart) details.preferredStartPenalty.appliedCount += 1;
    }

    if (preferredDays.length > 0) {
      details.preferredDayPenalty.eligibleCount += 1;
      if (!preferredDays.includes(assignment.day)) details.preferredDayPenalty.appliedCount += 1;
    }

    if (latePreference > 0 || preferredTimeRange) {
      details.lateHourPenalty.eligibleCount += 1;
      const latePenalty = getPreferredTimeRangePenalty(assignment.start, preferredTimeRange)
        + (latePreference > 0
          ? Math.max(0, Math.round(((assignment.start - 8 * 60) * latePreference) / 60))
          : 0);
      if (latePenalty > 0) details.lateHourPenalty.appliedCount += 1;
    }
  }

  const groupingPairs = getPracticalGroupingPairs(uniqueItems);
  details.groupingBonus.eligibleCount = groupingPairs.length;
  for (const pair of groupingPairs) {
    const first = assignmentById.get(pair.firstId);
    const second = assignmentById.get(pair.secondId);
    if (first && second && first.roomId != null && second.roomId != null
      && first.day === second.day && first.start === second.start
      && String(first.roomId) === String(second.roomId)) {
      details.groupingBonus.appliedCount += 1;
    }
  }

  const reportedSlotsByLecturer = new Map();
  Object.entries(availabilityByLecturerId || {}).forEach(([lecturerId, lecturerEntries]) => {
    const reportedSlots = new Set();
    Object.values(lecturerEntries || {}).forEach((entry) => {
      Object.keys(entry?.slots || {}).forEach((key) => {
        if (entry.slots[key] === true) reportedSlots.add(key);
      });
    });
    reportedSlotsByLecturer.set(Number(lecturerId), reportedSlots);
  });

  for (let firstIndex = 0; firstIndex < uniqueItems.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < uniqueItems.length; secondIndex += 1) {
      const firstItem = uniqueItems[firstIndex];
      const secondItem = uniqueItems[secondIndex];
      if (firstItem.lecturerId == null || secondItem.lecturerId == null) continue;
      const firstReportedSlots = reportedSlotsByLecturer.get(Number(firstItem.lecturerId)) || new Set();
      const secondReportedSlots = reportedSlotsByLecturer.get(Number(secondItem.lecturerId)) || new Set();
      if (![...firstReportedSlots].some((slotKey) => secondReportedSlots.has(slotKey))) continue;

      details.adjacencyBonus.eligibleCount += 1;
      const first = assignmentById.get(firstItem.id);
      const second = assignmentById.get(secondItem.id);
      if (!first || !second || first.day !== second.day) continue;
      if (first.start + (Number(firstItem.duration) || 15) === second.start
        || second.start + (Number(secondItem.duration) || 15) === first.start) {
        details.adjacencyBonus.appliedCount += 1;
      }
    }
  }

  const unscheduledLessons = unscheduledLessonCount
    ?? uniqueItems.filter((item) => !assignmentById.has(item.id)).length;
  const assignmentsByLecturerAndDay = new Map();
  for (const assignment of plan || []) {
    const item = itemById.get(assignment.courseId);
    if (item?.lecturerId == null) continue;
    const key = `${item.lecturerId}|${assignment.day}`;
    if (!assignmentsByLecturerAndDay.has(key)) assignmentsByLecturerAndDay.set(key, []);
    assignmentsByLecturerAndDay.get(key).push({ assignment, item });
  }
  for (const lecturerAssignments of assignmentsByLecturerAndDay.values()) {
    lecturerAssignments.sort((left, right) => left.assignment.start - right.assignment.start);
    for (let firstIndex = 0; firstIndex < lecturerAssignments.length; firstIndex += 1) {
      const first = lecturerAssignments[firstIndex];
      const firstEnd = first.assignment.start + (Number(first.item.duration) || 15);
      for (let secondIndex = firstIndex + 1; secondIndex < lecturerAssignments.length; secondIndex += 1) {
        const second = lecturerAssignments[secondIndex];
        if (!haveOverlappingOccurrences(first.item, second.item)) continue;
        const gapMinutes = second.assignment.start - firstEnd;
        const hasInterveningLesson = lecturerAssignments.some((intervening, index) => {
          if (index === firstIndex || index === secondIndex
            || !haveOverlappingOccurrences(first.item, intervening.item)
            || !haveOverlappingOccurrences(second.item, intervening.item)) return false;
          const interveningStart = intervening.assignment.start;
          const interveningEnd = interveningStart + (Number(intervening.item.duration) || 15);
          return interveningStart < second.assignment.start && interveningEnd > firstEnd;
        });
        if (hasInterveningLesson) continue;
        details.windowGapPenalty.eligibleCount += 1;
        if (gapMinutes > 15) details.windowGapPenalty.appliedCount += 1;
      }
    }
  }

  const spreadDays = (allowedDays || []).filter((day) => (
    getCandidateStarts(day, allowedSlotsByDay, endMinutes).length > 0
  ));
  if (spreadDays.length > 1) {
    const dayCounts = new Map(spreadDays.map((day) => [day, 0]));
    (plan || []).forEach((assignment) => {
      if (dayCounts.has(assignment.day)) dayCounts.set(assignment.day, dayCounts.get(assignment.day) + 1);
    });
    const totalPlanned = [...dayCounts.values()].reduce((sum, count) => sum + count, 0);
    details.spreadPenalty.eligibleCount = spreadDays.length;
    details.spreadPenalty.appliedCount = [...dayCounts.values()].filter((count) => (
      Math.abs(count * spreadDays.length - totalPlanned) > 0
    )).length;
  }

  details.unscheduledPenalty.eligibleCount = uniqueItems.length;
  details.unscheduledPenalty.appliedCount = unscheduledLessons;
  return details;
};

const calculateFallbackObjectiveValue = (...args) => calculateFallbackObjectiveBreakdown(...args).total;

const objectiveBreakdownKeys = [
  'lecturerPreferencePenalty',
  'preferredStartPenalty',
  'preferredDayPenalty',
  'lateHourPenalty',
  'windowGapPenalty',
  'spreadPenalty',
  'groupingBonus',
  'adjacencyBonus',
  'unscheduledPenalty',
  'total',
];

const isObjectiveBreakdownValid = (breakdown, objectiveValue) => (
  breakdown != null
  && objectiveValue != null
  && objectiveBreakdownKeys.every((key) => Number.isFinite(breakdown[key]))
  && Math.abs(Number(breakdown.total) - Number(objectiveValue)) <= 1e-6
);

const ensureObjectiveBreakdown = (
  optimizationReport,
  plan,
  items,
  allowedDays,
  allowedSlotsByDay,
  preferences,
  availabilityByLecturerId,
  endMinutes,
  unscheduledPenaltyPerLesson
) => {
  if (isObjectiveBreakdownValid(
    optimizationReport.objectiveBreakdown,
    optimizationReport.objectiveValue
  )) {
    return optimizationReport.objectiveBreakdown;
  }
  if (optimizationReport.objectiveValue == null) return null;

  const breakdown = calculateFallbackObjectiveBreakdown(
    plan,
    items,
    allowedDays,
    allowedSlotsByDay,
    preferences,
    availabilityByLecturerId,
    endMinutes,
    unscheduledPenaltyPerLesson
  );
  if (Math.abs(breakdown.total - Number(optimizationReport.objectiveValue)) > 1e-6) {
    const error = new Error(
      'Nie można odtworzyć rozbicia funkcji celu: suma składników nie zgadza się z wynikiem CP-SAT.'
    );
    error.code = 'OBJECTIVE_BREAKDOWN_MISMATCH';
    throw error;
  }
  return breakdown;
};

const solveScheduleWithFallback = async (
  algorithm,
  items,
  allowedDays,
  allowedSlotsByDay,
  preferences,
  availabilityByLecturerId = {},
  allowedRoomIds = [],
  roomNamesMap = {},
  endMinutes,
  roomCapacities = {}
) => {
  const generationStartedAt = Date.now();
  const primaryAlgorithm = algorithm === 'cp-sat' ? 'cp-sat' : 'heuristic';
  const solveWithHeuristic = () => solveSchedule(
    items, allowedDays, allowedSlotsByDay, preferences,
    availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, roomCapacities
  );
  const solveWithCpSat = (heuristicPlan) => solveScheduleWithCpSat(
    items, allowedDays, allowedSlotsByDay, preferences,
    availabilityByLecturerId, allowedRoomIds, roomNamesMap, endMinutes, roomCapacities,
    heuristicPlan
  );
  const heuristicResult = solveWithHeuristic();
  let primaryResult;
  try {
    primaryResult = primaryAlgorithm === 'cp-sat'
      ? await solveWithCpSat(heuristicResult.plan)
      : heuristicResult;
  } catch (error) {
    if (primaryAlgorithm !== 'cp-sat') throw error;
    // CP-SAT (WASM) może przekroczyć limit pamięci lub zostać przerwany.
    // W takiej sytuacji zwracamy plan heurystyczny zamiast błędu 500.
    console.error('CP-SAT nie ukończył obliczeń, używam planu heurystycznego:', error?.message || error);
    return {
      ...heuristicResult,
      optimization: {
        algorithm: 'cp-sat+heuristic-fallback',
        status: 'FALLBACK',
        fallbackUsed: true,
        fallbackAlgorithm: 'heuristic',
        originalAlgorithm: 'cp-sat',
        solveTimeSeconds: (Date.now() - generationStartedAt) / 1000,
        error: String(error?.message || error),
      },
    };
  }
  if (primaryResult.unscheduled.length === 0) return primaryResult;

  if (primaryAlgorithm === 'heuristic') return primaryResult;

  const fallbackAlgorithm = 'heuristic';
  const fallbackResult = heuristicResult;
  if (fallbackResult.plan.length <= primaryResult.plan.length) return primaryResult;
  const unscheduledLessons = fallbackResult.unscheduled.length;
  const objectiveBreakdown = calculateFallbackObjectiveBreakdown(
    fallbackResult.plan,
    items,
    allowedDays,
    allowedSlotsByDay,
    preferences,
    availabilityByLecturerId,
    endMinutes,
    primaryResult.optimization.unscheduledPenaltyPerLesson,
    unscheduledLessons
  );
  const objectiveValue = objectiveBreakdown.total;
  const unscheduledPenalty = objectiveBreakdown.unscheduledPenalty;

  return {
    ...fallbackResult,
    optimization: {
      ...fallbackResult.optimization,
      algorithm: `${primaryAlgorithm}+${fallbackAlgorithm}-fallback`,
      fallbackUsed: true,
      fallbackAlgorithm,
      originalAlgorithm: primaryAlgorithm,
      status: 'FALLBACK',
      solverObjectiveValue: getSolverObjectiveValue(primaryResult.optimization)
        ?? primaryResult.optimization.objectiveValue,
      solverObjectiveSource: 'cp-sat',
      objectiveValue,
      objectiveBreakdown,
      objectiveValueSource: 'fallback-plan-evaluation-including-unscheduled-penalty',
      unscheduledLessons,
      unscheduledPenalty,
      unscheduledPenaltyPerLesson: primaryResult.optimization.unscheduledPenaltyPerLesson,
      solveTimeSeconds: (Date.now() - generationStartedAt) / 1000,
    },
  };
};

const filterClassesForScheduling = (rows = [], options = {}) => {
  const subjectIds = toNumericIds(options?.subjectIds);
  const lecturerIds = toNumericIds(options?.lecturerIds);
  const parsedSemesterFilters = Array.isArray(options?.parsedSemesterFilters) ? options.parsedSemesterFilters : [];
  const studyMode = normalizeStudyMode(options?.studyMode);

  const matchingRows = rows.filter((row) => {
    const subjectMatches = subjectIds.length === 0 || subjectIds.includes(toSafeInteger(row?.idprzedmiotu));
    const lecturerMatches = lecturerIds.length === 0 || lecturerIds.includes(toSafeInteger(row?.wykladowca_id));
    if (!subjectMatches || !lecturerMatches) return false;
    return matchesCourseFilter(row, parsedSemesterFilters);
  });

  if (matchingRows.length > 0) {
    return matchingRows;
  }

  return rows.filter((row) => {
    const subjectMatches = subjectIds.length === 0 || subjectIds.includes(toSafeInteger(row?.idprzedmiotu));
    const lecturerMatches = lecturerIds.length === 0 || lecturerIds.includes(toSafeInteger(row?.wykladowca_id));
    if (!subjectMatches || !lecturerMatches) return false;

    const rowMode = normalizeStudyMode(row?.tryb);
    if (studyMode && rowMode && studyMode !== rowMode) return false;

    return true;
  });
};

const buildLecturerAvailabilityMap = (availabilityRows = []) => {
  const availabilityByLecturerId = {};

  for (const row of availabilityRows) {
    const lecturerId = toSafeInteger(row.wykladowca_id);
    if (!lecturerId) continue;

    if (!availabilityByLecturerId[lecturerId]) {
      availabilityByLecturerId[lecturerId] = {};
    }

    const semKey = `${row.semestr_numer}|${normalizeStudyMode(row.tryb_studiow)}|${String(row.specjalnosc || '').trim()}`;
    const availability = row.availability && typeof row.availability === 'object' ? row.availability : {};
    const slots = {};
    const rawSegmentRanges = {};

    for (const [day, dayConfig] of Object.entries(availability)) {
      const normalizedDay = normalizeDay(day);
      if (!normalizedDay || !dayConfig || typeof dayConfig !== 'object') continue;
      if (dayConfig.enabled === false) continue;

      for (const segment of Array.isArray(dayConfig.segments) ? dayConfig.segments : []) {
        if (!segment?.start || !segment?.end) continue;
        const startMinutesValue = parseTime(segment.start);
        const endMinutesValue = parseTime(segment.end);
        if (startMinutesValue == null || endMinutesValue == null || endMinutesValue <= startMinutesValue) continue;

        if (!rawSegmentRanges[normalizedDay]) {
          rawSegmentRanges[normalizedDay] = [];
        }
        rawSegmentRanges[normalizedDay].push({ start: startMinutesValue, end: endMinutesValue });

        for (let current = startMinutesValue; current < endMinutesValue; current += 15) {
          slots[`${normalizedDay}|${current}`] = true;
        }
      }
    }
    const mergedSegmentRanges = {};
    const mergedSegmentStarts = {};

    for (const [day, ranges] of Object.entries(rawSegmentRanges)) {
      const sortedRanges = [...ranges].sort((a, b) => a.start - b.start);
      const merged = [];

      for (const range of sortedRanges) {
        const last = merged[merged.length - 1];
        if (!last || range.start > last.end) {
          merged.push({ ...range });
        } else if (range.end > last.end) {
          last.end = range.end;
        }
      }

      mergedSegmentRanges[day] = merged;
      mergedSegmentStarts[day] = new Set(merged.map((range) => range.start));
    }

    availabilityByLecturerId[lecturerId][semKey] = {
      explicit: true,
      slots,
      segmentStarts: mergedSegmentStarts,
      segmentRanges: mergedSegmentRanges,
      rawSegmentRanges,
    };
  }

  return availabilityByLecturerId;
};

async function generateAndSavePlan(options, pool, onProgress) {
  let client;
  const generationStartedAt = process.hrtime.bigint();
  const reportProgress = (stage, details = {}) => {
    if (typeof onProgress === 'function') onProgress({ stage, details });
  };
  try {
    const {
      selectedDays = [],
      preferredLecturerDays = [],
      selectedSubjectIds = [],
      selectedLecturerIds = [],
      selectedRoomIds = [],
      selectedSemesters: incomingSemesters = [],
      lecturerPreferences = {},
      windowPreference,
      latePreference,
      preferredTimeStart,
      preferredTimeEnd,
      spreadPreference,
      studyMode = 'STAC',
      algorithm = 'cp-sat',
      randomize,
      maxHour,
      optimizationProfile,
      scenarioName,
      scenarioDescription,
      parentPlanId,
      opis,
      wygenerowany_przez,
    } = options || {};

    const resolvedProfile = resolveOptimizationProfile(optimizationProfile, {
      windowPreference,
      latePreference,
      spreadPreference,
      maxHour,
      maxTimeSeconds: options?.maxTimeSeconds,
    });
    const effectiveWindowPreference = resolvedProfile.windowPreference;
    const effectiveLatePreference = resolvedProfile.latePreference;
    const effectiveSpreadPreference = resolvedProfile.spreadPreference;
    const effectiveMaxHour = resolvedProfile.maxHour;
    const normalizedScenarioName = typeof scenarioName === 'string' && scenarioName.trim()
      ? scenarioName.trim().slice(0, 150)
      : null;
    const normalizedScenarioDescription = typeof scenarioDescription === 'string' && scenarioDescription.trim()
      ? scenarioDescription.trim()
      : null;
    const safeParentPlanId = Number.isInteger(Number(parentPlanId)) && Number(parentPlanId) > 0
      ? Number(parentPlanId)
      : null;

    const rawTimeStart = String(preferredTimeStart || '').trim();
    const rawTimeEnd = String(preferredTimeEnd || '').trim();
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if ((rawTimeStart || rawTimeEnd)
      && (!timePattern.test(rawTimeStart)
        || !timePattern.test(rawTimeEnd)
        || parseTime(rawTimeEnd) <= parseTime(rawTimeStart))) {
      const error = new Error('Podaj prawidłowy przedział godzinowy: obie godziny w formacie HH:MM, a koniec po początku.');
      error.isUserInputError = true;
      throw error;
    }
    const preferredTimeRange = rawTimeStart && rawTimeEnd
      ? { start: parseTime(rawTimeStart), end: parseTime(rawTimeEnd) }
      : null;

    const rawMaxWindowMinutes = options?.maxWindowMinutes;
    const parsedMaxWindowMinutes = Number(rawMaxWindowMinutes);
    if (rawMaxWindowMinutes !== undefined
    && (String(rawMaxWindowMinutes).trim() === ''
      || !/^\d+$/.test(String(rawMaxWindowMinutes).trim())
      || !Number.isInteger(parsedMaxWindowMinutes)
      || parsedMaxWindowMinutes < 0
      || parsedMaxWindowMinutes > 720
      || parsedMaxWindowMinutes % 15 !== 0)) {
    throw new Error('Maksymalna długość okienka musi wynosić od 0 do 720 minut, co 15 minut');
    }

    const selectedSemesters = Array.isArray(incomingSemesters) && incomingSemesters.length > 0
      ? incomingSemesters
      : (Array.isArray(options?.effectiveSelectedSemesters) ? options.effectiveSelectedSemesters : []);

    const allowedDays = Array.isArray(selectedDays) && selectedDays.length > 0
      ? selectedDays.map(normalizeDay).filter((day) => weekdays.includes(day))
      : (studyMode === 'STAC'
        ? ['Poniedzialek', 'Wtorek', 'Sroda', 'Czwartek', 'Piatek']
        : ['Piatek', 'Sobota', 'Niedziela']);

    const preferredDays = Array.isArray(preferredLecturerDays)
      ? preferredLecturerDays.map(normalizeDay).filter((day) => weekdays.includes(day))
      : [];

    const subjectIds = toNumericIds(selectedSubjectIds);
    const lecturerIds = toNumericIds(selectedLecturerIds);
    const roomIds = toNumericIds(selectedRoomIds);

    const parsedSemesterFilters = (Array.isArray(selectedSemesters) ? selectedSemesters : [])
      .map((value) => {
        if (typeof value !== 'string') return null;
        const [semestr, tryb, specjalnosc] = value.split('|');
        const normalizedSemestr = String(semestr || '').trim();
        const semestrs = normalizedSemestr
          ? getSemesterNumbers(normalizedSemestr)
          : [];
        const normalizedTryb = String(tryb || '').trim();
        const normalizedSpec = String(specjalnosc || '').trim();
        return { semestrs, tryb: normalizedTryb || null, specjalnosc: normalizedSpec || null };
      })
      .filter((filter) => Array.isArray(filter?.semestrs) && filter.semestrs.length > 0);

    // Jeśli użytkownik wybrał tylko jeden tryb studiów (np. same NSTAC),
    // użyj tego trybu jako głównego dla całego generowania. To szczególnie
    // ważne dla logiki fallback, która w razie braku dopasowań, będzie
    // szukać jakichkolwiek zajęć z tego trybu.
    const modesInSelection = new Set(parsedSemesterFilters.map(f => f.tryb).filter(Boolean));
    const effectiveStudyMode = modesInSelection.size === 1
      ? [...modesInSelection][0]
      : studyMode;

    const startMinutes = 8 * 60;
    const endMinutes = effectiveMaxHour * 60;
    const allowedSlotsByDay = {};

    for (const day of allowedDays) {
      allowedSlotsByDay[day] = buildSlots(startMinutes, endMinutes, 15);
    }

    reportProgress('loading');
    client = await pool.connect();
    await client.query('BEGIN');

    const scenarioMetadata = {
      optimizationProfileLabel: resolvedProfile.label,
      weights: {
        windowPreference: effectiveWindowPreference,
        latePreference: effectiveLatePreference,
        spreadPreference: effectiveSpreadPreference,
      },
      maxHour: effectiveMaxHour,
    };
    const planResult = await client.query(
      `INSERT INTO plan (data_utworzenia, opis, wygenerowany_przez, selected_semesters, study_mode,
                         optimization_profile, scenario_name, scenario_description, scenario_metadata, parent_plan_id)
       VALUES (CURRENT_TIMESTAMP, $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       RETURNING id_plan, data_utworzenia`,
      [
        opis || normalizedScenarioName || 'Plan wygenerowany przez planistę',
        wygenerowany_przez || null,
        JSON.stringify(selectedSemesters || []),
        normalizeStudyMode(studyMode),
        resolvedProfile.id,
        normalizedScenarioName,
        normalizedScenarioDescription,
        JSON.stringify(scenarioMetadata),
        safeParentPlanId,
      ]
    );
    const planId = planResult.rows[0].id_plan;

    const classesResult = await client.query(`
            SELECT z.idzajecia, z.czas, z.typ AS zajecia_typ, z.sala_id, z.data_rozpoczecia, z.data_zakonczenia,
              z.tydzien_od, z.tydzien_do, z.cykl_tygodniowy,
             p.specjalnosc, p.idprzedmiotu, p.nazwa, p.semestr, p.ilosc_godz, p.tryb, z.dozwolone_dni,
             z.grupa, COALESCE(z.wykladowca_id, p.wykladowca_id) AS wykladowca_id,
             COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', NULLIF(BTRIM(w.tytul_naukowy), ''), NULLIF(BTRIM(w.imie), ''), NULLIF(BTRIM(w.nazwisko), ''))), ''), 'Brak wykładowcy') AS lecturer,
             array_agg(gd.nazwa) FILTER (WHERE gd.nazwa IS NOT NULL) AS grupy
      FROM zajecia z
      JOIN przedmiot p ON z.przedmiot_id = p.idprzedmiotu
      LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, p.wykladowca_id) = w.idwykladowca
      LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
      LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
      GROUP BY z.idzajecia, p.idprzedmiotu, w.imie, w.nazwisko, w.tytul_naukowy, p.specjalnosc
      ORDER BY z.idzajecia
    `);

    let classesFromDb = filterClassesForScheduling(classesResult.rows, {
      subjectIds,
      lecturerIds,
      parsedSemesterFilters,
      studyMode: effectiveStudyMode,
    });

    if (classesFromDb.length === 0) {
      const error = new Error('Brak zajęć pasujących do wybranych kryteriów.');
      error.isUserInputError = true;
      throw error;
    }
    reportProgress('preparing', { itemCount: classesFromDb.length });

    const roomNamesMap = {};
    const roomCapacities = {};
    const timeAndDayToSlotId = {};
    const slotRows = await client.query('SELECT id_slot, day_of_week, start_time FROM slots');
    slotRows.rows.forEach((row) => {
      const day = normalizeDay(row.day_of_week);
      const start = parseTime(row.start_time);
      if (day && start != null) {
        if (!timeAndDayToSlotId[day]) timeAndDayToSlotId[day] = {};
        timeAndDayToSlotId[day][start] = toSafeInteger(row.id_slot);
      }
    });

    const finalRoomIds = roomIds.length > 0
      ? roomIds
      : (await client.query('SELECT id_sala FROM sala')).rows.map((row) => toSafeInteger(row.id_sala)).filter(Boolean);

    if (finalRoomIds.length > 0) {
      const roomRows = await client.query(
        'SELECT id_sala, nazwa, limit_studentow FROM sala WHERE id_sala = ANY($1::int[])',
        [finalRoomIds]
      );
      roomRows.rows.forEach((row) => {
        const roomId = toSafeInteger(row.id_sala);
        if (roomId == null) return;
        roomNamesMap[roomId] = row.nazwa;
        roomCapacities[roomId] = row.limit_studentow == null ? null : Number(row.limit_studentow);
      });
    }

    const availabilityByLecturerId = {};
    const lecturerIdsToLoad = lecturerIds.length > 0
      ? lecturerIds
      : [...new Set(classesFromDb.map((row) => toSafeInteger(row.wykladowca_id)).filter(Boolean))];
    let activePlanIds = [];
    if (lecturerIdsToLoad.length > 0) {
      const planReports = await client.query(
        `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
         FROM plan p JOIN raport r ON r.plan_id_fk = p.id_plan
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
      );
      activePlanIds = [...new Set(getCurrentPlanSelections(planReports.rows)
        .map((selection) => toSafeInteger(selection.planId))
        .filter((id) => id != null && id !== planId))];
    }
    const existingPlanAssignments = lecturerIdsToLoad.length > 0
      ? (await client.query(
        `SELECT pz.zajecia_id AS "courseId",
                COALESCE(z.wykladowca_id, p.wykladowca_id) AS "lecturerId",
                pz.day_of_week AS day, pz.start_time AS "startTime", pz.end_time AS "endTime",
                z.data_rozpoczecia, z.data_zakonczenia, z.tydzien_od, z.tydzien_do,
                z.cykl_tygodniowy, p.semestr, p.tryb, p.specjalnosc
         FROM plan_zajec pz
         JOIN zajecia z ON z.idzajecia = pz.zajecia_id
         JOIN przedmiot p ON p.idprzedmiotu = z.przedmiot_id
         WHERE pz.plan_id = ANY($1::int[])
           AND pz.start_time IS NOT NULL
           AND pz.end_time IS NOT NULL
           AND COALESCE(z.wykladowca_id, p.wykladowca_id) = ANY($2::int[])`,
        [activePlanIds, lecturerIdsToLoad]
      )).rows.map((row) => ({
        courseId: toSafeInteger(row.courseId),
        lecturerId: toSafeInteger(row.lecturerId),
        day: normalizeDay(row.day),
        start: parseTime(row.startTime),
        end: parseTime(row.endTime),
        data_rozpoczecia: row.data_rozpoczecia,
        data_zakonczenia: row.data_zakonczenia,
        tydzien_od: row.tydzien_od,
        tydzien_do: row.tydzien_do,
        cykl_tygodniowy: row.cykl_tygodniowy,
        semestr: row.semestr,
        tryb: row.tryb,
        specjalnosc: row.specjalnosc,
      })).filter((assignment) => assignment.lecturerId != null
        && assignment.day
        && assignment.start != null
        && assignment.end != null
        && assignment.end > assignment.start
        && (parsedSemesterFilters.length === 0 || parsedSemesterFilters.some((filter) => {
          const bookingSemesters = getSemesterNumbers(assignment.semestr);
          const semesterMatches = bookingSemesters.some((semester) => filter.semestrs.includes(semester));
          const modeMatches = !filter.tryb
            || normalizeStudyMode(filter.tryb) === normalizeStudyMode(assignment.tryb);
          return semesterMatches && modeMatches;
        })))
      : [];

    const lecturerPreferencesFromDb = {};
    if (lecturerIdsToLoad.length > 0) {
      const preferenceRows = await client.query(
        'SELECT wykladowca_id, slot_id, waga_kary FROM preferencje_wykladowcy WHERE wykladowca_id = ANY($1::int[])',
        [lecturerIdsToLoad]
      );
      preferenceRows.rows.forEach((row) => {
        const lecturerId = toSafeInteger(row.wykladowca_id);
        const slotId = toSafeInteger(row.slot_id);
        if (lecturerId == null || slotId == null) return;
        if (!lecturerPreferencesFromDb[lecturerId]) lecturerPreferencesFromDb[lecturerId] = {};
        lecturerPreferencesFromDb[lecturerId][slotId] = Number(row.waga_kary) || 0;
      });
    }

    if (lecturerIdsToLoad.length > 0) {
      try {
        const currentAcademicYear = getCurrentAcademicYear();
        const availabilityRows = await client.query(
          'SELECT wykladowca_id, availability, semestr_numer, tryb_studiow, specjalnosc FROM wykladowca_availability WHERE wykladowca_id = ANY($1::int[]) AND rok_akademicki = $2',
          [lecturerIdsToLoad, currentAcademicYear]
        );

        Object.assign(
          availabilityByLecturerId,
          buildLecturerAvailabilityMap(availabilityRows.rows)
        );
      } catch (error) {
        console.warn('Could not load lecturer availability, proceeding without it.', error.message);
      }
    }

    let allItems = deduplicateItems(buildItemsFromRows(classesFromDb));

    const zajeciaIds = [...new Set(allItems.map((item) => item.originalId).filter((id) => id != null))];
    const enrollmentsByZajeciaId = {};
    if (zajeciaIds.length > 0) {
      const enrollmentsRes = await client.query('SELECT zajecia_id, student_id FROM grupa WHERE zajecia_id = ANY($1::int[])', [zajeciaIds]);
      for (const row of enrollmentsRes.rows) {
        const zajeciaId = toSafeInteger(row.zajecia_id);
        const studentId = toSafeInteger(row.student_id);
        if (zajeciaId == null || studentId == null) continue;
        if (!enrollmentsByZajeciaId[zajeciaId]) {
          enrollmentsByZajeciaId[zajeciaId] = new Set();
        }
        enrollmentsByZajeciaId[zajeciaId].add(studentId);
      }
    }

    allItems = allItems.map((item) => ({
      ...item,
      students: new Set(enrollmentsByZajeciaId[item.originalId] || []),
    }));

    const studentsByGroup = new Map();
    allItems.forEach((item) => {
      if (isLectureType(item)) return;
      let semNums = getSemesterNumbers(item.semestr);
      if (semNums.length === 1 && semNums[0] === '3') {
        semNums = ['5', '6'];
      }
      const spec = String(item.specjalnosc || '');
      semNums.forEach((sem) => {
        const key = `${sem}|${spec}`;
        if (!studentsByGroup.has(key)) {
          studentsByGroup.set(key, new Set());
        }
        item.students.forEach((studentId) => studentsByGroup.get(key).add(studentId));
      });
    });

    allItems = allItems.map((item) => {
      if (!isLectureType(item)) return item;
      let semNums = getSemesterNumbers(item.semestr);
      if (semNums.length === 1 && semNums[0] === '3') {
        semNums = ['5', '6'];
      }
      const lectureSpec = String(item.specjalnosc || '');
      const lectureStudents = new Set(item.students || []);

      semNums.forEach((sem) => {
        if (lectureSpec) {
          const specKey = `${sem}|${lectureSpec}`;
          const generalKey = `${sem}|`;
          studentsByGroup.get(specKey)?.forEach((studentId) => lectureStudents.add(studentId));
          studentsByGroup.get(generalKey)?.forEach((studentId) => lectureStudents.add(studentId));
        } else {
          for (const [key, studentSet] of studentsByGroup.entries()) {
            if (key.startsWith(`${sem}|`)) {
              studentSet.forEach((studentId) => lectureStudents.add(studentId));
            }
          }
        }
      });

      return { ...item, students: lectureStudents };
    });

    if (randomize) {
      allItems = shuffleArray(allItems);
    } else {
      allItems.sort((a, b) => b.duration - a.duration || a.name.localeCompare(b.name));
    }

    const generationPreferences = {
      preferredLecturerDays: preferredDays,
      windowPreference: effectiveWindowPreference,
      latePreference: effectiveLatePreference,
      preferredTimeRange,
      ...(rawMaxWindowMinutes !== undefined
        ? { maxWindowMinutes: parsedMaxWindowMinutes }
        : {}),
      spreadPreference: effectiveSpreadPreference,
      morningPenalty: resolvedProfile.morningPenalty,
      lecturerPreferences: { ...lecturerPreferencesFromDb, ...(lecturerPreferences || {}) },
      timeAndDayToSlotId,
      availabilityByLecturerId,
      existingPlanAssignments,
      studyMode,
      selectedSemesters: [...new Set((Array.isArray(selectedSemesters) ? selectedSemesters : []).map((item) => String(item || '').trim()).filter(Boolean))],
      algorithm,
      optimizationProfile: resolvedProfile.id,
      maxTimeSeconds: resolvedProfile.maxTimeSeconds,
    };

    const solverStartedAt = process.hrtime.bigint();
    reportProgress('solving', {
      itemCount: allItems.length,
      roomCount: finalRoomIds.length,
      slotCount: allowedDays.reduce((count, day) => count + getCandidateStarts(day, allowedSlotsByDay, endMinutes).length, 0),
      algorithm: generationPreferences.algorithm,
    });
    const solveResult = await solveScheduleWithFallback(
      generationPreferences.algorithm,
      allItems,
      allowedDays,
      allowedSlotsByDay,
      generationPreferences,
      availabilityByLecturerId,
      finalRoomIds,
      roomNamesMap,
      endMinutes,
      roomCapacities
    );
    const solverFinishedAt = process.hrtime.bigint();
    const { plan: bigRawPlan, unscheduled: bigUnscheduled } = solveResult;

    const dedupedPlan = bigRawPlan || [];
    reportProgress('saving', { scheduledCount: dedupedPlan.length, unscheduledCount: bigUnscheduled?.length || 0 });

    if (dedupedPlan.length > 0) {
      const values = [];
      const placeholders = [];
      let index = 1;

      for (const entry of dedupedPlan) {
        const safeRoomId = toSafeInteger(entry.roomId)
        const safeZajeciaId = toSafeInteger(entry.sourceId ?? entry.courseId);
        if (safeZajeciaId == null) continue;

        const startTimeStr = formatTime(entry.start);
        const endTimeStr = formatTime(entry.start + entry.duration);
        values.push(planId, safeRoomId, safeZajeciaId, entry.day, startTimeStr, endTimeStr);
        placeholders.push(`($${index}, $${index + 1}, $${index + 2}, $${index + 3}, $${index + 4}, $${index + 5})`);
        index += 6;
      }

      if (placeholders.length > 0) {
        await client.query(
          `INSERT INTO plan_zajec (plan_id, sala_id, zajecia_id, day_of_week, start_time, end_time)
           VALUES ${placeholders.join(', ')}`,
          values
        );
      }
    }

    const allResults = {};
    const itemById = new Map(allItems.map((item) => [item.id, item]));
    const bigUnscheduledItems = (bigUnscheduled || []).map((unscheduledItem) => ({
      ...unscheduledItem,
      reasons: diagnoseUnscheduledItem(
        itemById.get(unscheduledItem.id),
        allowedDays,
        allowedSlotsByDay,
        availabilityByLecturerId,
        generationPreferences,
        finalRoomIds,
        roomCapacities,
        endMinutes
      ),
    }));

    Object.assign(allResults, buildSelectionResults(
      allItems,
      dedupedPlan,
      bigUnscheduledItems,
      selectedSemesters,
      generationPreferences,
      solveResult.optimization,
      { allowedDays, allowedSlotsByDay, availabilityByLecturerId, endMinutes }
    ));
    const now = process.hrtime.bigint();
    const generationBreakdownMs = {
      preparation: Number(solverStartedAt - generationStartedAt) / 1e6,
      solver: Number(solverFinishedAt - solverStartedAt) / 1e6,
      postSolverBeforeReport: Number(now - solverFinishedAt) / 1e6,
    };
    Object.values(allResults).forEach((result) => {
      result.stats.generationBreakdownMs = generationBreakdownMs;
      result.stats.diagnosticSummary = summarizeUnscheduledReasons(result.unscheduled || []);
    });
    const aggregatedStats = {}; // Aggregation logic can be added here if needed in the future.

    await removeOverriddenManualVariants(client, allResults);
    await client.query('INSERT INTO raport (plan_id_fk, zawartosc) VALUES ($1, $2)', [planId, JSON.stringify({ results: allResults, unscheduled: bigUnscheduledItems, stats: aggregatedStats, scenario: { name: normalizedScenarioName, description: normalizedScenarioDescription, optimizationProfile: resolvedProfile.id } })]);
    await client.query('COMMIT');
    reportProgress('completed', { scheduledCount: dedupedPlan.length, unscheduledCount: bigUnscheduledItems.length });
    Object.defineProperties(allResults, {
      planId: { value: planId, enumerable: false, configurable: true },
      metadata: {
        value: {
          id_plan: planId,
          planId,
          opis: opis || normalizedScenarioName || 'Plan wygenerowany przez planistę',
          data_utworzenia: planResult.rows[0].data_utworzenia,
          scenarioName: normalizedScenarioName,
          scenarioDescription: normalizedScenarioDescription,
          optimizationProfile: resolvedProfile.id,
          optimizationProfileLabel: resolvedProfile.label,
          studyMode: normalizeStudyMode(studyMode),
          selectedSemesters: selectedSemesters || [],
        },
        enumerable: false,
        configurable: true,
      },
    });
    return allResults;
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
    }
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

module.exports = {
  generateAndSavePlan,
  scorePlacement,
  canPlace,
  haveOverlappingOccurrences,
  getPracticalGroupingPairs,
  solveSchedule,
  solveScheduleWithFallback,
  diagnoseUnscheduledItem,
  calculateFallbackObjectiveValue,
  calculateFallbackObjectiveBreakdown,
  calculateFallbackObjectiveBreakdownDetails,
  ensureObjectiveBreakdown,
  calculatePlanStats,
  getBestLecturerAvailability,
  buildLecturerAvailabilityMap,
  matchesCourseFilter,
  filterClassesForScheduling,
  buildSelectionResults,
};
