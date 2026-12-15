const { getSemesterNumbers } = require('./utils');
const {
  normalizePlanSpecialization,
  getSharedPlanSpecializations,
} = require('./manual-plan-specialization');
const { haveOverlappingOccurrences } = require('./scheduler');
const { getCurrentPlanSelections } = require('./current-plan-selections');

const formatScheduleConflictContext = (conflict = {}, fallback = {}) => {
  const conflictSemesters = Array.isArray(conflict.semesters) && conflict.semesters.length > 0
    ? conflict.semesters
    : Array.isArray(conflict.semester ?? fallback.semester)
      ? conflict.semester ?? fallback.semester
      : getSemesterNumbers(conflict.semester ?? fallback.semester);
  const semesters = [...new Set(conflictSemesters.map(String))];
  const rawSpecialization = conflict.specialization ?? fallback.specialization;
  const normalizedSpecialization = normalizePlanSpecialization(rawSpecialization);
  const specialization = !normalizedSpecialization
    || ['OGÓLNE', 'GENERAL'].includes(normalizedSpecialization.toLocaleUpperCase('pl-PL'))
    ? 'ogólnej'
    : normalizedSpecialization;
  const semesterLabel = semesters.length === 1 ? 'semestrze' : 'semestrach';
  return `${semesterLabel} ${semesters.join(', ') || '?'}, na specjalności ${specialization}`;
};

const normalizeDay = (value) => String(value || '')
  .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLowerCase();

const toMinutes = (value) => {
  const [hours, minutes] = String(value || '').slice(0, 5).split(':').map(Number);
  return hours * 60 + minutes;
};

const normalizeGroups = (groups) => new Set(
  (Array.isArray(groups) ? groups : [groups])
    .flatMap((group) => String(group || '').split(/\s*[,+/;&]\s*/))
    .map((group) => group.trim().toLocaleLowerCase('pl-PL'))
    .filter(Boolean)
);

const normalizeStudentIds = (students) => new Set(
  (students instanceof Set ? [...students] : Array.isArray(students) ? students : [])
    .filter((studentId) => studentId != null)
    .map(String)
);

const getLecturerId = (entry) => (
  entry.lecturerId ?? entry.wykladowca_id ?? entry.lecturer_id ?? entry.idwykladowca
);

const shareSemester = (left, right) => {
  const leftSemesters = getSemesterNumbers(left.semester ?? left.semesters);
  const rightSemesters = getSemesterNumbers(right.semester ?? right.semesters);
  return leftSemesters.length === 0 || rightSemesters.length === 0
    || leftSemesters.some((semester) => rightSemesters.includes(semester));
};

const getEntryTime = (entry) => entry.time
  || (entry.startTime && entry.endTime ? `${entry.startTime} - ${entry.endTime}` : '');

const getEntryCourseId = (entry) => entry.courseId ?? entry.sourceId ?? entry.zajecia_id;
const normalizeCourseId = (value) => {
  if (value == null) return null;
  const text = String(value).trim();
  const baseId = text.match(/^(\d+)(?:-\d+)?$/)?.[1];
  return baseId == null ? text : baseId;
};

const getConflictType = (resource) => ({
  'prowadzący': { code: 'LECTURER_DOUBLE_BOOKED', label: 'Prowadzący', severity: 'critical' },
  'sala': { code: 'ROOM_DOUBLE_BOOKED', label: 'Sala', severity: 'critical' },
  'grupa': { code: 'GROUP_DOUBLE_BOOKED', label: 'Grupa', severity: 'critical' },
  'studenci': { code: 'STUDENT_DOUBLE_BOOKED', label: 'Studenci', severity: 'critical' },
}[resource] || { code: 'SCHEDULE_OVERLAP', label: resource, severity: 'warning' });

const formatConflictTime = (minutes) => (
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
);

const normalizeStudyMode = (value) => (
  ['NST', 'NSTAC'].includes(String(value || '').trim().toUpperCase()) ? 'NSTAC' : 'STAC'
);

const getConflictingResources = (candidate, entry) => {
  const resources = [];
  const candidateLecturerId = getLecturerId(candidate);
  const entryLecturerId = getLecturerId(entry);
  if (candidateLecturerId != null && entryLecturerId != null
    && String(candidateLecturerId) === String(entryLecturerId)) {
    resources.push('prowadzący');
  }
  if (candidate.roomId != null && entry.roomId != null
    && String(candidate.roomId) === String(entry.roomId)) {
    resources.push('sala');
  }
  const candidateGroups = normalizeGroups(candidate.group ?? candidate.groups);
  const entryGroups = normalizeGroups(entry.group ?? entry.groups);
  if (shareSemester(candidate, entry)
    && [...candidateGroups].some((group) => entryGroups.has(group))) {
    resources.push('grupa');
  }
  const candidateStudents = normalizeStudentIds(candidate.studentIds ?? candidate.students);
  const entryStudents = normalizeStudentIds(entry.studentIds ?? entry.students);
  const isWholeYearLecture = (item) => {
    const type = String(item.type || item.planType || '')
      .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLocaleLowerCase('pl-PL');
    if (!type.includes('wyklad') && !type.includes('lecture')) return false;
    const specialization = normalizePlanSpecialization(item.specialization ?? item.specjalnosc);
    return !specialization
      || ['OGÓLNE', 'GENERAL'].includes(specialization)
      || getSharedPlanSpecializations(
        item.semester ?? item.semesters,
        item.specialization ?? item.specjalnosc,
        item.type
      ).length > 0;
  };
  if (entry.studentConflict === true
    || [...candidateStudents].some((studentId) => entryStudents.has(studentId))
    || (shareSemester(candidate, entry)
      && normalizeStudyMode(candidate.studyMode) === normalizeStudyMode(entry.studyMode)
      && (isWholeYearLecture(candidate) || isWholeYearLecture(entry)))) {
    resources.push('studenci');
  }
  return resources;
};

const isSameScheduleEntry = (candidate, entry, candidateStart) => {
  if (candidate.planEntryId != null && entry.planEntryId != null
    && Number(candidate.planEntryId) === Number(entry.planEntryId)) return true;
  if (candidate.entryId != null && entry.entryId != null
    && Number(candidate.entryId) === Number(entry.entryId)) return true;
  const candidateCourseId = getEntryCourseId(candidate);
  const sourceDay = candidate.sourceDay ?? candidate.previousDay ?? candidate.day;
  const sourceStart = candidate.sourceStartTime ?? candidate.previousStartTime ?? candidateStart;
  return candidateCourseId != null
    && candidate.planId != null
    && String(entry.planId) === String(candidate.planId)
    && normalizeCourseId(getEntryCourseId(entry)) === normalizeCourseId(candidateCourseId)
    && normalizeDay(entry.day) === normalizeDay(sourceDay)
    && String(getEntryTime(entry)).split('-')[0].trim() === sourceStart;
};

const findScheduleConflictsInEntries = (candidate, entries, {
  ignoreMatchingCourse = false,
  resources: resourceFilter = null,
} = {}) => {
  const [candidateStart, candidateEnd] = getEntryTime(candidate).split('-').map((part) => part.trim());
  const candidateStartMinutes = toMinutes(candidateStart);
  const candidateEndMinutes = toMinutes(candidateEnd);
  if (!candidateStart || !candidateEnd
    || !Number.isFinite(candidateStartMinutes)
    || !Number.isFinite(candidateEndMinutes)
    || candidateEndMinutes <= candidateStartMinutes) return [];

  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    if (isSameScheduleEntry(candidate, entry, candidateStart)) return [];
    const candidateCourseId = getEntryCourseId(candidate);
    if (ignoreMatchingCourse && candidateCourseId != null
      && normalizeCourseId(getEntryCourseId(entry)) === normalizeCourseId(candidateCourseId)) return [];

    const [entryStart, entryEnd] = getEntryTime(entry).split('-').map((part) => part.trim());
    const entryStartMinutes = toMinutes(entryStart);
    const entryEndMinutes = toMinutes(entryEnd);
    if (!entryStart || !entryEnd
      || !Number.isFinite(entryStartMinutes)
      || !Number.isFinite(entryEndMinutes)
      || entryEndMinutes <= entryStartMinutes
      || normalizeDay(entry.day) !== normalizeDay(candidate.day)
      || Math.max(entryStartMinutes, candidateStartMinutes)
        >= Math.min(entryEndMinutes, candidateEndMinutes)
      || !haveOverlappingOccurrences(entry, candidate)) {
      return [];
    }

    const conflicts = getConflictingResources(candidate, entry)
      .filter((resource) => !resourceFilter || resourceFilter.includes(resource));
    if (conflicts.length === 0) return [];
    const overlapStart = Math.max(candidateStartMinutes, entryStartMinutes);
    const overlapEnd = Math.min(candidateEndMinutes, entryEndMinutes);
    const types = conflicts.map(getConflictType);
    return [{
      courseId: getEntryCourseId(entry),
      entryId: entry.planEntryId ?? entry.entryId,
      planEntryId: entry.planEntryId ?? entry.entryId,
      name: entry.name || entry.fullName,
      type: entry.type || entry.planType || null,
      roomId: entry.roomId ?? entry.sala_id ?? null,
      room: entry.room || entry.sala || null,
      groups: Array.isArray(entry.group ?? entry.groups)
        ? (entry.group ?? entry.groups)
        : entry.group ?? entry.groups ?? null,
      group: entry.group ?? entry.groups ?? null,
      day: entry.day,
      time: getEntryTime(entry),
      planId: entry.planId,
      semesters: getSemesterNumbers(entry.semester),
      studyMode: entry.studyMode,
      specialization: entry.specialization,
      resources: conflicts,
      types,
      severity: types.some((type) => type.severity === 'critical') ? 'critical' : 'warning',
      overlap: `${formatConflictTime(overlapStart)} - ${formatConflictTime(overlapEnd)}`,
    }];
  });
};

const keepCrossPlanRelevantResourceConflicts = (conflicts, candidate) => conflicts.flatMap((conflict) => {
  const isOtherPlan = candidate.planId != null
    && conflict.planId != null
    && String(conflict.planId) !== String(candidate.planId);
  if (!isOtherPlan) return [conflict];
  const resources = (conflict.resources || []).filter((resource) => (
    resource === 'prowadzący' || resource === 'grupa' || resource === 'sala' || resource === 'studenci'
  ));
  return resources.length > 0 ? [{ ...conflict, resources }] : [];
});

const findLecturerConflictsInEntries = (candidate, entries, options = {}) => (
  findScheduleConflictsInEntries(candidate, entries, {
    ...options,
    resources: ['prowadzący'],
  })
);

const getActivePlanSelections = async (queryable) => {
  const result = await queryable.query(
    `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
     FROM plan p
     JOIN raport r ON r.plan_id_fk = p.id_plan
     ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
  );
  return getCurrentPlanSelections(result.rows);
};

const findScheduleConflictsInCurrentPlans = async (queryable, {
  planId,
  candidate,
  reportEntries = [],
  planIds,
  ignoreMatchingCourse = false,
  resources = null,
} = {}) => {
  const conflictCandidate = candidate.planId == null && planId != null
    ? { ...candidate, planId }
    : candidate;
  const currentSelections = planIds
    ? []
    : await getActivePlanSelections(queryable);
  const currentPlanIds = planIds || [
    ...new Set([
      ...currentSelections.map((selection) => Number(selection.planId))
        .filter((id) => Number.isSafeInteger(id)),
      ...(planId == null ? [] : [Number(planId)]),
    ]),
  ];
  const activeReportEntries = currentSelections.flatMap((selection) => (
    selection.report.results?.[selection.planKey]?.plan || []
  ).map((entry) => ({
    ...entry,
    planId: selection.planId,
    semester: entry.semester ?? selection.semester,
    studyMode: entry.studyMode ?? selection.studyMode,
    specialization: entry.specialization ?? selection.specialization,
  })));
  const selectedPlanIds = new Set(currentSelections.map((selection) => String(selection.planId)));
  const selectedEntryIds = new Set(activeReportEntries
    .map((entry) => entry.planEntryId)
    .filter((id) => id != null)
    .map(String));
  const relevantReportEntries = (Array.isArray(reportEntries) ? reportEntries : []).filter((entry) => {
    if (planIds || entry.planId == null || !selectedPlanIds.has(String(entry.planId))) return true;
    return entry.planEntryId != null && selectedEntryIds.has(String(entry.planEntryId));
  });
  const reportConflicts = keepCrossPlanRelevantResourceConflicts(findScheduleConflictsInEntries(conflictCandidate, [
    ...activeReportEntries,
    ...relevantReportEntries,
  ], {
    ignoreMatchingCourse,
    resources,
  }), conflictCandidate);
  const databaseConflicts = await findConflictsInOtherPlans(queryable, {
    planId,
    planIds: currentPlanIds,
    includeSamePlan: true,
    ignoreMatchingCourse,
    resources,
    entryIds: planIds
      ? undefined
      : [...new Set(activeReportEntries
        .map((entry) => Number(entry.planEntryId))
        .filter((id) => Number.isSafeInteger(id) && id > 0))],
    candidate,
  });
  const uniqueConflicts = new Map();
  [...reportConflicts, ...databaseConflicts].forEach((conflict) => {
    const key = [
      conflict.planId ?? '',
      conflict.courseId ?? '',
      normalizeDay(conflict.day),
      String(conflict.time || ''),
    ].join('|');
    const existing = uniqueConflicts.get(key);
    if (!existing) {
      uniqueConflicts.set(key, conflict);
      return;
    }
    if (existing.entryId == null && conflict.entryId != null) {
      existing.entryId = conflict.entryId;
    }
    if (existing.planEntryId == null && conflict.planEntryId != null) {
      existing.planEntryId = conflict.planEntryId;
    }
    existing.semesters = [...new Set([...(existing.semesters || []), ...(conflict.semesters || [])])];
    existing.resources = [...new Set([...(existing.resources || []), ...(conflict.resources || [])])];
    existing.types = [...new Map(
      [...(existing.types || []), ...(conflict.types || [])]
        .map((type) => [type.code, type])
    ).values()];
    if (conflict.severity === 'critical') existing.severity = 'critical';
  });
  return [...uniqueConflicts.values()];
};

const findConflictsInOtherPlans = async (queryable, {
  planId,
  candidate,
  ignoreMatchingCourse = false,
  includeSamePlan = false,
  planIds,
  entryIds,
  resources: resourceFilter = null,
}) => {
  const [startTime, endTime] = getEntryTime(candidate).split('-').map((part) => part.trim());
  if (!startTime || !endTime
    || (Array.isArray(planIds) && planIds.length === 0)
    || (Array.isArray(entryIds) && entryIds.length === 0)) return [];
  const conflictCandidate = candidate.planId == null && planId != null
    ? { ...candidate, planId }
    : candidate;
  const candidateCourseId = getEntryCourseId(candidate);
  const courseId = Number(normalizeCourseId(candidateCourseId));
  const hasStudentCourseId = candidateCourseId != null
    && Number.isSafeInteger(courseId)
    && courseId > 0;
  const entryIdsParameterIndex = hasStudentCourseId ? 4 : 3;
  const planIdsParameterIndex = hasStudentCourseId
    ? (Array.isArray(entryIds) ? 5 : 4)
    : (Array.isArray(entryIds) ? 4 : 3);
  const studentConflictExpression = hasStudentCourseId
    ? `EXISTS (
         SELECT 1
         FROM grupa candidate_enrollment
         JOIN grupa scheduled_enrollment
           ON scheduled_enrollment.student_id = candidate_enrollment.student_id
         WHERE candidate_enrollment.zajecia_id = $3::int
           AND scheduled_enrollment.zajecia_id = pz.zajecia_id
       )`
    : 'FALSE';
  const queryParameters = [startTime, endTime];
  if (hasStudentCourseId) queryParameters.push(courseId);
  if (Array.isArray(entryIds)) queryParameters.push(entryIds);
  if (Array.isArray(planIds)) queryParameters.push(planIds);
  const result = await queryable.query(
    `SELECT pz.plan_id AS "planId", pz.id_plan_zajec AS "entryId", pz.zajecia_id AS "courseId",
            pz.day_of_week AS day,
            pz.start_time::text AS "startTime", pz.end_time::text AS "endTime",
            pz.sala_id AS "roomId", pr.semestr AS semester, pr.tryb AS "studyMode",
            pr.specjalnosc AS specialization, pr.nazwa AS name,
            z.typ AS type,
            COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId",
            (SELECT array_agg(DISTINCT ge.student_id)
             FROM grupa ge
             WHERE ge.zajecia_id = z.idzajecia) AS "studentIds",
            z.data_rozpoczecia, z.data_zakonczenia, z.tydzien_od, z.tydzien_do,
            z.cykl_tygodniowy, ${studentConflictExpression} AS "studentConflict",
            array_agg(DISTINCT gd.nazwa) FILTER (WHERE gd.nazwa IS NOT NULL) AS groups
     FROM plan_zajec pz
     JOIN zajecia z ON z.idzajecia = pz.zajecia_id
     JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
     LEFT JOIN zajecia_grupy zg ON zg.zajecia_id = z.idzajecia
     LEFT JOIN grupy_dziekanskie gd ON gd.id_grupy = zg.grupa_id
     WHERE pz.start_time < $2::time
       AND pz.end_time > $1::time
       ${Array.isArray(entryIds) ? `AND pz.id_plan_zajec = ANY($${entryIdsParameterIndex}::int[])` : ''}
       ${Array.isArray(planIds) ? `AND pz.plan_id = ANY($${planIdsParameterIndex}::int[])` : ''}
     GROUP BY pz.plan_id, pz.id_plan_zajec, pz.day_of_week, pz.start_time, pz.end_time, pz.sala_id,
               pz.zajecia_id, z.idzajecia,
               pr.semestr, pr.tryb, pr.specjalnosc, pr.nazwa, z.wykladowca_id, pr.wykladowca_id,
              z.data_rozpoczecia, z.data_zakonczenia, z.tydzien_od, z.tydzien_do,
              z.cykl_tygodniowy`,
    queryParameters
  );
  const rows = result.rows.map((row) => ({
    ...row,
    time: `${String(row.startTime).slice(0, 5)} - ${String(row.endTime).slice(0, 5)}`,
    entryId: row.entryId,
  }));
  const filteredRows = rows.filter((row) => {
    if (ignoreMatchingCourse
      && normalizeCourseId(row.courseId) === normalizeCourseId(getEntryCourseId(candidate))) return false;
    if (String(row.planId) === String(planId) && !includeSamePlan) return false;
    if (String(row.planId) === String(planId)
      && isSameScheduleEntry(candidate, { ...row, planEntryId: row.entryId }, startTime)) return false;
    return true;
  });
  return keepCrossPlanRelevantResourceConflicts(
    findScheduleConflictsInEntries(conflictCandidate, filteredRows, { resources: resourceFilter }),
    conflictCandidate
  );
};

module.exports = {
  formatScheduleConflictContext,
  getEntryCourseId,
  normalizeCourseId,
  findConflictsInOtherPlans,
  findLecturerConflictsInEntries,
  findScheduleConflictsInEntries,
  findScheduleConflictsInCurrentPlans,
};
