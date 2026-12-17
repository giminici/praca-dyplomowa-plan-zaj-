// routes/plan.js
const express = require('express');
const pool = require('../db.js');
const ExcelJS = require('exceljs');
const { randomInt } = require('node:crypto');
const router = express.Router();
const scheduler = require('../common/scheduler');
const {
  addScheduledHardConstraint,
  calculateGeneratedPlanSoftStats,
  getScheduledHardConstraintWeight,
} = require('../common/generated-plan-hard-stats');
const { getSemesterNumbers } = require('../common/utils');
const {
  getApprovedSelectionKeys,
  getBlockedSelectionKeys,
  getCurrentPlanSelections,
} = require('../common/current-plan-selections');
const {
  normalizePlanSpecialization,
  matchesManualPlanSpecialization,
  getSharedPlanSpecializations,
} = require('../common/manual-plan-specialization');
const {
  findScheduleConflictsInEntries,
  findScheduleConflictsInCurrentPlans,
  formatScheduleConflictContext,
} = require('../common/plan-conflicts');
const { getCurrentGeneratedPlanLecturerEntries } = require('../common/generated-plan-schedule');
const { getGenerationProgress, updateGenerationProgress } = require('../common/generation-progress');
const {
  getAvailabilityScopeValidationError,
  normalizeAvailabilitySpecialization,
} = require('../common/api-contracts');
const { buildPlanIcs } = require('../common/plan-ics');
const { summarizeReport, compareReports } = require('../common/scenario-compare');
const { buildPlanCsv, buildPlanIcs: buildDatabasePlanIcs } = require('../common/plan-export');
const { notifyPlanGenerated } = require('../common/integration-webhook');
const {
  getOpenSlotSuggestions,
  hasDeclaredAvailability,
  inspectMoveResolution,
} = require('../common/conflict-resolution');

// PostgreSQL zwraca kolumnę JSONB jako obiekt, a starsze schematy mogą
// zwracać tekst. Obsługujemy oba warianty przy odczycie zapisanych planów.
const parseReportContent = (value) => {
  if (value && typeof value === 'object') return value;
  return JSON.parse(value);
};

// Wiersze planów wraz z decyzjami dyrektora. Publiczne widoki korzystają
// wyłącznie z wariantów zatwierdzonych lub jawnie opublikowanych.
const publicPlanRowsSql = `SELECT p.id_plan, p.data_utworzenia, p.selected_semesters, p.study_mode, p.opis,
       r.zawartosc,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('planKey', pr.plan_key, 'status', pr.status))
         FROM plan_reviews pr
         WHERE pr.plan_id = p.id_plan
       ), '[]'::jsonb) AS reviews
FROM plan p
JOIN raport r ON r.plan_id_fk = p.id_plan
ORDER BY p.data_utworzenia DESC, p.id_plan DESC`;

const getPublicPlanRows = async (queryable) => {
  const result = await queryable.query(publicPlanRowsSql);
  return Array.isArray(result.rows) ? result.rows : [];
};

const getPublicCurrentSelections = (planRows, semesterFilter = 'all') => (
  getCurrentPlanSelections(planRows, semesterFilter, {
    approvedSelections: getApprovedSelectionKeys(planRows),
    blockedSelections: getBlockedSelectionKeys(planRows),
  })
);

const saveManualPlanReport = async (client, planId, report) => {
  await client.query(
    'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
    [planId, JSON.stringify(report)]
  );
  await client.query(
    'UPDATE plan SET data_utworzenia = CURRENT_TIMESTAMP WHERE id_plan = $1',
    [planId]
  );
  // Każda zmiana zawartości planu wymaga ponownego zatwierdzenia, zanim
  // wróci on do widoków studenta, wykładowcy i gościa.
  await client.query(
    `UPDATE plan_reviews
     SET status = 'pending_review',
         reviewed_by = NULL,
         reviewed_at = NOW()
     WHERE plan_id = $1 AND status = 'approved'`,
    [planId]
  );
};

const toSafeInteger = (value) => {
  if (value == null) return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
};

const formatPlanDateOnly = (value) => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const input = String(value || '').trim();
  const isoDate = input.match(/^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/);
  if (isoDate) return isoDate[1];

  const parsedDate = new Date(input);
  return Number.isNaN(parsedDate.getTime())
    ? null
    : `${parsedDate.getFullYear()}-${String(parsedDate.getMonth() + 1).padStart(2, '0')}-${String(parsedDate.getDate()).padStart(2, '0')}`;
};

const formatPlanTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const normalizePlanStudyMode = (value) => ['NST', 'NSTAC'].includes(String(value || '').trim().toUpperCase()) ? 'NSTAC' : 'STAC';
const normalizePlanDay = (value) => String(value || '')
  .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLowerCase();
const getCurrentAcademicYear = () => {
  const now = new Date();
  const year = now.getFullYear();
  return now.getMonth() >= 9 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
};
const getLecturerAvailabilityRows = async (queryable, lecturerId) => {
  if (lecturerId == null) return [];
  const currentAcademicYear = getCurrentAcademicYear();
  const result = await queryable.query(
    `SELECT semestr_numer, tryb_studiow, specjalnosc, availability, submitted_at, TRUE AS is_proposed
     FROM wykladowca_availability_proposed
     WHERE wykladowca_id = $1 AND rok_akademicki = $2
     UNION ALL
     SELECT semestr_numer, tryb_studiow, specjalnosc, availability, NULL AS submitted_at, FALSE AS is_proposed
     FROM wykladowca_availability
     WHERE wykladowca_id = $1 AND rok_akademicki = $2`,
    [lecturerId, currentAcademicYear]
  );
  return result.rows;
};
const getCurrentPlanScheduleEntries = async (queryable, planIds) => {
  const uniquePlanIds = [...new Set((Array.isArray(planIds) ? planIds : [])
    .map(Number)
    .filter(Number.isSafeInteger))];
  if (uniquePlanIds.length === 0) return [];
  const result = await queryable.query(
    `SELECT pz.plan_id AS "planId", pz.id_plan_zajec AS "planEntryId",
            pz.zajecia_id AS "courseId", pz.day_of_week AS day,
            pz.start_time::text AS "startTime", pz.end_time::text AS "endTime",
            pz.sala_id AS "roomId", pr.semestr AS semester,
            pr.tryb AS "studyMode", pr.specjalnosc AS specialization,
            pr.nazwa AS name, z.typ AS type,
            COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId",
            (SELECT array_agg(DISTINCT ge.student_id)
             FROM grupa ge
             WHERE ge.zajecia_id = z.idzajecia) AS "studentIds",
            z.data_rozpoczecia, z.data_zakonczenia, z.tydzien_od, z.tydzien_do,
            z.cykl_tygodniowy,
            (SELECT array_agg(DISTINCT gd.nazwa)
             FROM zajecia_grupy zg
             JOIN grupy_dziekanskie gd ON gd.id_grupy = zg.grupa_id
             WHERE zg.zajecia_id = z.idzajecia) AS groups
     FROM plan_zajec pz
     JOIN zajecia z ON z.idzajecia = pz.zajecia_id
     JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
     WHERE pz.plan_id = ANY($1::int[])`,
    [uniquePlanIds]
  );
  return result.rows.map((entry) => ({
    ...entry,
    time: `${String(entry.startTime).slice(0, 5)} - ${String(entry.endTime).slice(0, 5)}`,
  }));
};
const mergePlanScheduleEntries = (...entryGroups) => {
  const entries = new Map();
  entryGroups.flat().forEach((entry) => {
    const key = [
      entry.planId ?? '',
      entry.planEntryId ?? entry.courseId ?? entry.sourceId ?? '',
      normalizePlanDay(entry.day),
      String(entry.time || ''),
    ].join('|');
    entries.set(key, { ...(entries.get(key) || {}), ...entry });
  });
  return [...entries.values()];
};
const getSharedLectureTargets = (semester, entry, sourceSpecialization) => (
  getSharedPlanSpecializations(
    semester,
    entry.specialization ?? entry.specjalnosc,
    entry.type
  ).filter((specialization) => specialization !== normalizePlanSpecialization(sourceSpecialization))
);
const normalizePlanVariantSpecialization = (value) => {
  const normalized = normalizePlanSpecialization(value);
  return ['OGÓLNE', 'GENERAL'].includes(normalized.toLocaleUpperCase('pl-PL')) ? '' : normalized;
};
const matchesPlanVariant = (planKey, semester, studyMode, specialization) => {
  const parts = String(planKey || '').split('|');
  if (parts.length !== 3 || !getSemesterNumbers(parts[0]).includes(semester)) return false;

  const modeIndex = parts.findIndex((part, index) => index > 0
    && ['ST', 'STAC', 'NST', 'NSTAC'].includes(String(part).trim().toUpperCase()));
  if (modeIndex < 0 || normalizePlanStudyMode(parts[modeIndex]) !== studyMode) return false;
  const specializationIndex = modeIndex === 1 ? 2 : 1;
  return normalizePlanVariantSpecialization(parts[specializationIndex])
    === normalizePlanVariantSpecialization(specialization);
};
const getPlanVariantSpecialization = (planKey) => {
  const parts = String(planKey || '').split('|');
  const modeIndex = parts.findIndex((part, index) => index > 0
    && ['ST', 'STAC', 'NST', 'NSTAC'].includes(String(part).trim().toUpperCase()));
  return parts[modeIndex === 1 ? 2 : 1] || '';
};

const removeGeneratedPlanVariant = async (client, semester, studyMode, specialization) => {
  const generatedPlans = await client.query(
    `SELECT p.id_plan, r.zawartosc
     FROM plan p
     JOIN raport r ON r.plan_id_fk = p.id_plan
     WHERE COALESCE(r.zawartosc->'metadata'->>'manual', 'false') <> 'true'
     FOR UPDATE OF p, r`
  );
  let removedPlanCount = 0;

  for (const row of generatedPlans.rows) {
    const report = parseReportContent(row.zawartosc);
    const results = report?.results;
    if (!results || typeof results !== 'object' || Array.isArray(results)) continue;

    const matchingKeys = Object.keys(results).filter((key) => (
      matchesPlanVariant(key, semester, studyMode, specialization)
    ));
    if (matchingKeys.length === 0) continue;

    const removedCourseIds = new Set();
    matchingKeys.forEach((key) => {
      (Array.isArray(results[key]?.plan) ? results[key].plan : []).forEach((entry) => {
        const courseId = toSafeInteger(entry.sourceId ?? entry.courseId);
        if (courseId != null) removedCourseIds.add(courseId);
      });
      delete results[key];
    });

    const remainingCourseIds = new Set(
      Object.values(results).flatMap((variant) => (
        Array.isArray(variant?.plan) ? variant.plan : []
      )).map((entry) => toSafeInteger(entry.sourceId ?? entry.courseId)).filter((id) => id != null)
    );

    if (Object.keys(results).length === 0) {
      await client.query('DELETE FROM plan WHERE id_plan = $1', [row.id_plan]);
    } else {
      await client.query(
        'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
        [row.id_plan, JSON.stringify(report)]
      );
      const obsoleteCourseIds = [...removedCourseIds].filter((id) => !remainingCourseIds.has(id));
      if (obsoleteCourseIds.length > 0) {
        await client.query(
          'DELETE FROM plan_zajec WHERE plan_id = $1 AND zajecia_id = ANY($2::int[])',
          [row.id_plan, obsoleteCourseIds]
        );
      }
    }
    removedPlanCount += 1;
  }

  return removedPlanCount;
};

const getOrCreateManualVariant = async (client, { semester, studyMode, specialization, sourcePlanId }) => {
  const planKey = `${semester}|${specialization || 'Ogólne'}|${studyMode}`;
  const existingResult = await client.query(
    `SELECT p.id_plan, r.zawartosc
     FROM plan p
     JOIN raport r ON r.plan_id_fk = p.id_plan
     WHERE r.zawartosc->'metadata'->>'manual' = 'true'
       AND r.zawartosc->'metadata'->>'semester' = $1
       AND r.zawartosc->'metadata'->>'studyMode' = $2
       AND COALESCE(r.zawartosc->'metadata'->>'specialization', '') = $3
     ORDER BY p.data_utworzenia DESC
     LIMIT 1
     FOR UPDATE OF p, r`,
    [semester, studyMode, specialization]
  );

  if (existingResult.rows.length > 0) {
    const result = existingResult.rows[0];
    const report = parseReportContent(result.zawartosc);
    if (!report.results?.[planKey]) {
      report.results = report.results || {};
      report.results[planKey] = { plan: [], unscheduled: [], stats: null, columnWidths: {}, activeDays: [] };
      await saveManualPlanReport(client, result.id_plan, report);
    }
    return { planId: result.id_plan, planKey, report, variant: report.results[planKey] };
  }

  await removeGeneratedPlanVariant(client, semester, studyMode, specialization);
  const newPlanResult = await client.query(
    `INSERT INTO plan (opis, wygenerowany_przez)
     SELECT $2, wygenerowany_przez FROM plan WHERE id_plan = $1
     RETURNING id_plan`,
    [sourcePlanId, `Plan ręczny: semestr ${semester} (${studyMode})`]
  );
  const planId = newPlanResult.rows[0].id_plan;
  const report = {
    results: {
      [planKey]: { plan: [], unscheduled: [], stats: null, columnWidths: {}, activeDays: [] },
    },
    unscheduled: [],
    stats: {},
    metadata: { manual: true, semester, studyMode, specialization },
  };
  await client.query(
    'INSERT INTO raport (plan_id_fk, zawartosc) VALUES ($1, $2::jsonb)',
    [planId, JSON.stringify(report)]
  );
  return { planId, planKey, report, variant: report.results[planKey] };
};

const synchronizeSharedLecture = async (
  client,
  { sourcePlanId, sourceEntry, semester, studyMode, sourceSpecialization, targetSpecializations }
) => {
  const sharedSpecializations = getSharedPlanSpecializations(
    semester,
    sourceEntry.specialization ?? sourceEntry.specjalnosc,
    sourceEntry.type
  );
  const sourceSpec = normalizePlanSpecialization(sourceSpecialization);
  const targets = targetSpecializations || sharedSpecializations.filter((item) => item !== sourceSpec);
  if (targets.length === 0) return [];

  const courseId = toSafeInteger(sourceEntry.courseId ?? sourceEntry.sourceId);
  if (courseId == null) throw new Error('Nie można zsynchronizować zajęć bez identyfikatora.');

  const synchronizedPlans = [];
  for (const targetSpecialization of targets) {
    const counterpart = await getOrCreateManualVariant(client, {
      semester,
      studyMode,
      specialization: targetSpecialization,
      sourcePlanId,
    });
    const matchingEntry = counterpart.variant.plan.find((entry) => (
      toSafeInteger(entry.courseId ?? entry.sourceId) === courseId
    ));
    if (matchingEntry) {
      const updateResult = await client.query(
        `UPDATE plan_zajec
         SET day_of_week = $3, start_time = $4::time, end_time = $5::time, sala_id = $6
         WHERE plan_id = $1 AND ${
           matchingEntry.planEntryId != null ? 'id_plan_zajec = $2' : 'zajecia_id = $2'
         }`,
        [
          counterpart.planId,
          matchingEntry.planEntryId ?? courseId,
          sourceEntry.day,
          sourceEntry.time.split(' - ')[0],
          sourceEntry.time.split(' - ')[1],
          sourceEntry.roomId ?? null,
        ]
      );
      if (updateResult.rowCount > 0) {
        Object.assign(matchingEntry, sourceEntry, { planEntryId: matchingEntry.planEntryId });
        await saveManualPlanReport(client, counterpart.planId, counterpart.report);
        synchronizedPlans.push(counterpart.planId);
        continue;
      }
    }

    const [startTime, endTime] = sourceEntry.time.split(' - ');
    const insertResult = await client.query(
      `INSERT INTO plan_zajec (plan_id, sala_id, zajecia_id, day_of_week, start_time, end_time)
       VALUES ($1, $2, $3, $4, $5::time, $6::time)
       RETURNING id_plan_zajec`,
      [counterpart.planId, sourceEntry.roomId ?? null, courseId, sourceEntry.day, startTime, endTime]
    );
    const synchronizedEntry = { ...sourceEntry, planEntryId: insertResult.rows[0].id_plan_zajec };
    if (matchingEntry) Object.assign(matchingEntry, synchronizedEntry);
    else counterpart.variant.plan.push(synchronizedEntry);
    await saveManualPlanReport(client, counterpart.planId, counterpart.report);
    synchronizedPlans.push(counterpart.planId);
  }
  return synchronizedPlans;
};

const synchronizeSharedLecturesFromCounterparts = async (client, { semester, studyMode, specialization }) => {
  const targetSpecialization = normalizePlanSpecialization(specialization);
  const sourcePlansResult = await client.query(
    `SELECT p.id_plan, r.zawartosc, r.zawartosc->'metadata'->>'specialization' AS specialization
     FROM plan p
     JOIN raport r ON r.plan_id_fk = p.id_plan
     WHERE r.zawartosc->'metadata'->>'manual' = 'true'
       AND r.zawartosc->'metadata'->>'semester' = $1
       AND r.zawartosc->'metadata'->>'studyMode' = $2
       AND COALESCE(r.zawartosc->'metadata'->>'specialization', '') <> $3
     ORDER BY p.data_utworzenia DESC
     FOR UPDATE OF p, r`,
    [semester, studyMode, specialization]
  );
  const seenCourseIds = new Set();
  for (const sourcePlan of sourcePlansResult.rows) {
    const sourceReport = parseReportContent(sourcePlan.zawartosc);
    const sourcePlanKey = Object.keys(sourceReport.results || {}).find((key) => (
      matchesPlanVariant(key, semester, studyMode, sourcePlan.specialization || '')
    ));
    const sourceEntries = sourceReport.results?.[sourcePlanKey]?.plan;
    if (!Array.isArray(sourceEntries)) continue;
    for (const entry of sourceEntries) {
      const courseId = toSafeInteger(entry.courseId ?? entry.sourceId);
      if (courseId == null || seenCourseIds.has(courseId)) continue;
      const courseResult = await client.query(
        `SELECT p.specjalnosc AS specialization, z.typ AS type
         FROM zajecia z
         JOIN przedmiot p ON p.idprzedmiotu = z.przedmiot_id
         WHERE z.idzajecia = $1`,
        [courseId]
      );
      const course = courseResult.rows[0];
      const sharedSpecializations = getSharedPlanSpecializations(
        semester,
        course?.specialization ?? entry.specialization ?? entry.specjalnosc,
        course?.type ?? entry.type ?? entry.typ
      );
      if (!sharedSpecializations.includes(targetSpecialization)) continue;
      await synchronizeSharedLecture(client, {
        sourcePlanId: sourcePlan.id_plan,
        sourceEntry: {
          ...entry,
          specialization: course?.specialization ?? entry.specialization ?? entry.specjalnosc,
          type: course?.type ?? entry.type ?? entry.typ,
        },
        semester,
        studyMode,
        sourceSpecialization: sourcePlan.specialization,
        targetSpecializations: [specialization],
      });
      seenCourseIds.add(courseId);
    }
  }
};

const removeSharedLecturesFromCounterparts = async (
  client,
  { semester, studyMode, courseIds, targetSpecializations }
) => {
  const safeCourseIds = [...new Set(courseIds.map(toSafeInteger).filter((id) => id != null))];
  if (targetSpecializations.length === 0 || safeCourseIds.length === 0) return false;

  const result = await client.query(
    `SELECT p.id_plan, r.zawartosc,
            r.zawartosc->'metadata'->>'specialization' AS specialization
     FROM plan p
     JOIN raport r ON r.plan_id_fk = p.id_plan
     WHERE r.zawartosc->'metadata'->>'manual' = 'true'
       AND r.zawartosc->'metadata'->>'semester' = $1
       AND r.zawartosc->'metadata'->>'studyMode' = $2
       AND r.zawartosc->'metadata'->>'specialization' = ANY($3::text[])
     ORDER BY p.data_utworzenia DESC
     FOR UPDATE OF p, r`,
    [semester, studyMode, targetSpecializations]
  );
  let removed = false;
  for (const counterpart of result.rows) {
    const report = parseReportContent(counterpart.zawartosc);
    const counterpartSpecialization = counterpart.specialization || '';
    const counterpartKey = `${semester}|${counterpartSpecialization || 'Ogólne'}|${studyMode}`;
    const variant = report.results?.[counterpartKey];
    if (variant && Array.isArray(variant.plan)) {
      const before = variant.plan.length;
      variant.plan = variant.plan.filter((entry) => (
        !safeCourseIds.includes(toSafeInteger(entry.courseId ?? entry.sourceId))
      ));
      if (variant.plan.length !== before) {
        await saveManualPlanReport(client, counterpart.id_plan, report);
        removed = true;
      }
    }
    const deleteResult = await client.query(
      'DELETE FROM plan_zajec WHERE plan_id = $1 AND zajecia_id = ANY($2::int[])',
      [counterpart.id_plan, safeCourseIds]
    );
    removed ||= deleteResult.rowCount > 0;
  }
  return removed;
};
const getPlanEntryZajeciaId = (entry) => {
  if (!entry || typeof entry !== 'object') return null;

  const parseCandidate = (value) => {
    if (value == null) return null;
    if (typeof value === 'number') return toSafeInteger(value);
    if (typeof value === 'string') {
      const direct = toSafeInteger(value);
      if (direct != null) return direct;
      const firstPart = value.split('-')[0];
      return toSafeInteger(firstPart);
    }
    return null;
  };

  const candidates = [entry.courseId, entry.sourceId, entry.id, entry.zajecia_id, entry.idzajecia];
  for (const candidate of candidates) {
    const safeValue = parseCandidate(candidate);
    if (safeValue != null) return safeValue;
  }
  return null;
};

const normalizeText = (value) => {
  if (value == null) return '';
  return String(value)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase();
};

const matchesLecturerEntry = (entry, lecturerId, lecturerName, lecturerSurname) => {
  if (!entry || typeof entry !== 'object') return false;

  const idFields = [entry.lecturerId, entry.wykladowca_id, entry.lecturer_id, entry.idwykladowca];
  for (const field of idFields) {
    const idValue = toSafeInteger(field);
    if (idValue != null && idValue === lecturerId) return true;
  }

  const lecturerText = String(entry.lecturer || entry.lektor || entry.instructor || '')
    .trim();
  if (!lecturerText) return false;

  const normalizedLecturer = normalizeText(lecturerText);
  if (lecturerName && normalizedLecturer === lecturerName) return true;
  if (lecturerSurname && normalizedLecturer.includes(lecturerSurname)) return true;

  return false;
};

router.get('/last', async (req, res) => {
  try {
    const publishedOnly = req.query.publishedOnly === 'true';
    let row;
    let results;

    if (publishedOnly) {
      // Widoki publiczne (student, gość) nie mogą zobaczyć planu, który nie
      // został jeszcze zatwierdzony lub opublikowany.
      const planRows = await getPublicPlanRows(pool);
      const selections = getPublicCurrentSelections(planRows);
      if (selections.length === 0) {
        return res.json({ empty: true, results: {}, metadata: {} });
      }
      const latestSelection = [...selections].sort((left, right) => (
        new Date(right.createdAt || 0) - new Date(left.createdAt || 0)
        || Number(right.planId) - Number(left.planId)
      ))[0];
      const latestPlanId = Number(latestSelection.planId);
      results = {};
      selections.forEach((selection) => {
        if (Number(selection.planId) !== latestPlanId) return;
        const variant = selection.report?.results?.[selection.planKey];
        if (variant) results[selection.planKey] = variant;
      });
      if (Object.keys(results).length === 0) {
        return res.json({ empty: true, results: {}, metadata: {} });
      }
      row = planRows.find((item) => Number(item.id_plan) === latestPlanId) || {};
    } else {
      // Pobierz zawartość ostatniego raportu z ostatniego wygenerowanego planu.
      const lastReportRes = await pool.query(
        `SELECT r.zawartosc, p.id_plan, p.selected_semesters, p.study_mode, p.data_utworzenia, p.opis
         FROM raport r
         JOIN plan p ON r.plan_id_fk = p.id_plan
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC
         LIMIT 1`
      );

      if (lastReportRes.rows.length === 0) {
        return res.json({ empty: true, results: {}, metadata: {} });
      }

      row = lastReportRes.rows[0];
      const reportContent = parseReportContent(row.zawartosc);
      if (!reportContent || !reportContent.results || Object.keys(reportContent.results).length === 0) {
        return res.json({ empty: true, results: {}, metadata: {} });
      }
      results = reportContent.results;
    }

    const overrideResult = await pool.query(
      `SELECT id_plan_day_override, override_date, source_day
       FROM global_plan_day_overrides ORDER BY override_date`
    );
    res.json({
      results,
      metadata: {
        id_plan: row.id_plan,
        selected_semesters: row.selected_semesters || [],
        study_mode: row.study_mode || 'STAC',
        data_utworzenia: row.data_utworzenia,
        opis: row.opis,
        dayOverrides: overrideResult.rows.map((override) => ({
          id: override.id_plan_day_override,
          planId: null,
          planKey: null,
          date: formatPlanDateOnly(override.override_date),
          sourceDay: override.source_day,
        })),
      },
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd pobierania ostatniego planu' });
  }
});

router.get('/student/:studentId', async (req, res) => {
  const { studentId } = req.params;
  const idNum = parseInt(studentId, 10);
  const requestedPlanId = toSafeInteger(req.query.planId);
  const requestedPlanKey = typeof req.query.planKey === 'string' ? req.query.planKey : null;
  const usePublicCurrentPlan = !requestedPlanId && !requestedPlanKey;
  if (isNaN(idNum)) {
      return res.status(400).json({ error: 'Nieprawidłowy ID studenta' });
  }

  try {
      // Get all zajecia_id for the student
      let studentGroupsRes = await pool.query('SELECT zajecia_id FROM grupa WHERE student_id = $1', [idNum]);
      if (studentGroupsRes.rows.length === 0) {
          const userAsStudentRes = await pool.query('SELECT idstudent FROM student WHERE uzytkownicy_id = $1 LIMIT 1', [idNum]);
          if (userAsStudentRes.rows.length > 0) {
              const studentId = userAsStudentRes.rows[0].idstudent;
              studentGroupsRes = await pool.query('SELECT zajecia_id FROM grupa WHERE student_id = $1', [studentId]);
          }
      }
      if (studentGroupsRes.rows.length === 0) {
          return res.json({ results: {}, dayOverrides: [] }); // Student is not in any group, return empty plan
      }
      const studentZajeciaIds = new Set(studentGroupsRes.rows.map(r => r.zajecia_id));

      let resultsToFilter = {};
      if (usePublicCurrentPlan) {
        const planRows = await getPublicPlanRows(pool);
        const requestedSemester = typeof req.query.semester === 'string' && /^[1-8]$/.test(req.query.semester)
          ? req.query.semester
          : 'all';
        const selections = getPublicCurrentSelections(planRows, requestedSemester);
        resultsToFilter = Object.fromEntries(new Map(selections.map((selection) => [
          selection.planKey,
          selection.report.results[selection.planKey],
        ])));
      } else {
        const lastPlanRes = requestedPlanId
          ? { rows: [{ id_plan: requestedPlanId }] }
          : await pool.query('SELECT id_plan FROM plan ORDER BY data_utworzenia DESC LIMIT 1');
        if (lastPlanRes.rows.length === 0) {
          return res.status(404).json({ error: 'Brak zapisanych planów' });
        }
        const planId = lastPlanRes.rows[0].id_plan;
        const reportRes = await pool.query('SELECT zawartosc FROM raport WHERE plan_id_fk = $1', [planId]);
        if (reportRes.rows.length === 0 || !reportRes.rows[0].zawartosc) {
          return res.status(404).json({ error: 'Nie znaleziono raportu dla ostatniego planu.' });
        }

        const reportContent = parseReportContent(reportRes.rows[0].zawartosc);
        if (!reportContent || !reportContent.results) {
          return res.json({ results: {} });
        }
        resultsToFilter = requestedPlanKey
          ? { [requestedPlanKey]: reportContent.results[requestedPlanKey] }
          : reportContent.results;
      }

      // Filter the selected plan entries for the student
      const studentPlanResults = {};
        for (const key in resultsToFilter) {
          const planData = resultsToFilter[key];
          const planEntries = Array.isArray(planData?.plan)
              ? planData.plan
              : Array.isArray(planData)
                ? planData
                : [];

          const studentSpecificPlan = planEntries.filter((zajecia) => {
              const entryId = getPlanEntryZajeciaId(zajecia);
              return entryId != null && studentZajeciaIds.has(entryId);
          });

          if (studentSpecificPlan.length > 0) {
              studentPlanResults[key] = { ...planData, plan: studentSpecificPlan };
          }
      }
      const overrideResult = await pool.query(
        `SELECT id_plan_day_override, override_date, source_day
         FROM global_plan_day_overrides ORDER BY override_date`
      );
      res.json({
        results: studentPlanResults,
        dayOverrides: overrideResult.rows.map((override) => ({
          id: override.id_plan_day_override,
          planId: null,
          planKey: null,
          date: formatPlanDateOnly(override.override_date),
          sourceDay: override.source_day,
        })),
      });
  } catch (err) {
      console.error('Błąd pobierania planu studenta:', err);
      res.status(500).json({ error: 'Błąd serwera podczas pobierania planu studenta' });
  }
});

const getLecturerPlanFromReport = (reportContent, lecturerId, lecturerNameNormalized, lecturerSurnameNormalized) => {
  if (!reportContent || !reportContent.results) return null;

  const lecturerResults = {};

  for (const key in reportContent.results) {
    const planData = reportContent.results[key];
    const planEntries = Array.isArray(planData)
      ? planData
      : Array.isArray(planData?.plan)
        ? planData.plan
        : [];

    const lecturerSpecific = planEntries.filter((entry) =>
      matchesLecturerEntry(entry, lecturerId, lecturerNameNormalized, lecturerSurnameNormalized)
    );

    if (lecturerSpecific.length > 0) {
      lecturerResults[key] = Array.isArray(planData)
        ? lecturerSpecific
        : { ...planData, plan: lecturerSpecific };
    }
  }

  return Object.keys(lecturerResults).length > 0 ? lecturerResults : null;
};

const getLecturerFullName = (row) => {
  if (!row) return null;
  const names = [row.imie, row.nazwisko].filter(Boolean).map((value) => String(value).trim());
  return names.length > 0 ? names.join(' ') : null;
};

const buildLecturerStructuredPlan = (rows) => rows.map((r) => ({
  day: r.day_of_week,
  time: `${r.time_day?.slice(0, 5)} - ${r.end_time_day?.slice(0, 5)}`,
  name: r.przedmiot || 'Zajęcia',
  type: r.typ,
  group: r.grupa_nazwa || r.grupa || null,
  room: r.sala_id ? `Sala ${r.sala_id}` : null,
  roomId: r.sala_id,
  courseId: r.zajecia_id,
}));

const getLecturerPlanResult = async (lecturerId, requestedPlanId = null, requestedPlanKey = null, semester = 'all') => {
  const [planRes, lecturerRes] = await Promise.all([
    requestedPlanId
      ? pool.query(
        `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
         FROM plan p
         JOIN raport r ON p.id_plan = r.plan_id_fk
         WHERE p.id_plan = $1
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`,
        [requestedPlanId]
      )
      : getPublicPlanRows(pool).then((rows) => ({ rows })),
    pool.query('SELECT imie, nazwisko FROM wykladowca WHERE idwykladowca = $1 LIMIT 1', [lecturerId]),
  ]);
  if (planRes.rows.length === 0) return { error: 'Brak zapisanych planów', status: 404 };

  const lecturerName = getLecturerFullName(lecturerRes.rows[0]);
  const lecturerNameNormalized = normalizeText(lecturerName);
  const lecturerSurnameNormalized = lecturerName ? normalizeText(lecturerName.split(' ').slice(-1)[0]) : null;

  const selections = requestedPlanId
    ? planRes.rows.map((row) => ({
      planId: row.id_plan,
      planKey: requestedPlanKey,
      report: parseReportContent(row.zawartosc),
    })).filter((selection) => !requestedPlanKey || selection.report.results?.[requestedPlanKey])
    : getPublicCurrentSelections(planRes.rows, semester);
  if (selections.length === 0) return { results: {} };

  const reportContent = { results: {}, metadata: {} };
  const studyModes = new Set();
  selections.forEach((selection) => {
    const report = selection.report || parseReportContent(planRes.rows.find((row) => row.id_plan === selection.planId)?.zawartosc);
    if (!report) return;
    if (selection.planKey) {
      reportContent.results[selection.planKey] = report.results?.[selection.planKey];
    } else {
      Object.assign(reportContent.results, report.results || {});
    }
    const studyMode = selection.studyMode || report.metadata?.study_mode;
    if (studyMode) studyModes.add(studyMode);
  });
  if (studyModes.size === 1) reportContent.metadata.study_mode = [...studyModes][0];
  if (studyModes.size > 1) reportContent.metadata.study_mode = 'MIXED';

  const planIds = [...new Set(selections.map((selection) => selection.planId))];
  const overrideResult = await pool.query(
    `SELECT id_plan_day_override, override_date, source_day
     FROM global_plan_day_overrides ORDER BY override_date`
  );
  reportContent.metadata.dayOverrides = overrideResult.rows.map((override) => ({
    id: override.id_plan_day_override,
    planId: null,
    planKey: null,
    date: formatPlanDateOnly(override.override_date),
    sourceDay: override.source_day,
  }));

  const reportPlan = getLecturerPlanFromReport(reportContent, lecturerId, lecturerNameNormalized, lecturerSurnameNormalized);
  if (reportPlan) return { results: reportPlan, metadata: reportContent.metadata };

  const fallbackPlan = await getFallbackLecturerPlan(planIds, lecturerId, semester);
  if (fallbackPlan) return { ...fallbackPlan, metadata: reportContent.metadata };

  return { results: {}, metadata: reportContent.metadata };
};

const getFallbackLecturerPlan = async (planId, lecturerId, semester = 'all') => {
  const structured = await pool.query(
    `SELECT pz.plan_id, pz.sala_id, pz.zajecia_id, pz.day_of_week,
            pz.start_time AS time_day, pz.end_time AS end_time_day,
            pr.nazwa AS przedmiot, pr.semestr, pr.tryb, z.typ,
            COALESCE(z.wykladowca_id, pr.wykladowca_id) AS wykładowca_id,
            COALESCE(gd.nazwa, z.grupa::text) AS grupa_nazwa
     FROM plan_zajec pz
     JOIN zajecia z ON pz.zajecia_id = z.idzajecia
     LEFT JOIN przedmiot pr ON z.przedmiot_id = pr.idprzedmiotu
     LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
     LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
     WHERE pz.plan_id = ANY($1::int[])
       AND COALESCE(z.wykladowca_id, pr.wykladowca_id) = $2
     ORDER BY pz.day_of_week, pz.start_time`,
    [Array.isArray(planId) ? planId : [planId], lecturerId]
  );

  const fallbackRows = semester === 'all'
    ? structured.rows
    : structured.rows.filter((row) => getSemesterNumbers(row.semestr).includes(String(semester)));
  if (fallbackRows.length === 0) return null;
  return {
    results: {
      [`lecturer_${lecturerId}`]: {
        plan: buildLecturerStructuredPlan(fallbackRows),
        stats: {},
        activeDays: [],
        unscheduled: [],
        columnWidths: {},
      },
    },
  };
};

router.get('/lecturer/:lecturerId', async (req, res) => {
  const { lecturerId } = req.params;
  const idNum = parseInt(lecturerId, 10);
  if (isNaN(idNum)) return res.status(400).json({ error: 'Nieprawidłowy ID wykładowcy' });

  try {
    const requestedSemester = typeof req.query.semester === 'string' && /^\d+$/.test(req.query.semester)
      ? req.query.semester
      : 'all';
    const result = await getLecturerPlanResult(
      idNum,
      toSafeInteger(req.query.planId),
      typeof req.query.planKey === 'string' ? req.query.planKey : null,
      requestedSemester
    );
    if (result.status) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  } catch (err) {
    console.error('Błąd pobierania planu wykładowcy:', err);
    res.status(500).json({ error: 'Błąd serwera podczas pobierania planu wykładowcy' });
  }
});

router.get('/list', async (req, res) => {
  try {
    const publishedOnly = req.query.currentOnly === 'true' && req.query.publishedOnly === 'true';
    const result = publishedOnly
      ? { rows: await getPublicPlanRows(pool) }
      : await pool.query(
        `SELECT p.id_plan, p.data_utworzenia, p.opis, r.zawartosc
         FROM plan p
         JOIN raport r ON p.id_plan = r.plan_id_fk
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
      );

    if (result.rows.length === 0) {
      return res.json([]);
    }

    const currentPlanValues = req.query.currentOnly === 'true'
      ? new Set((publishedOnly
        ? getPublicCurrentSelections(result.rows)
        : getCurrentPlanSelections(result.rows)).map((selection) => (
        `${selection.planId}|${selection.planKey}`
      )))
      : null;
    const availablePlans = [];
    result.rows.forEach(row => {
      const reportContent = parseReportContent(row.zawartosc);
      if (!reportContent || !reportContent.results) {
        return;
      }

      const planDate = new Date(row.data_utworzenia).toLocaleString('pl-PL');

      Object.keys(reportContent.results).forEach(planKey => {
        const value = `${row.id_plan}|${planKey}`;
        if (currentPlanValues && !currentPlanValues.has(value)) return;
        let label;

        const parts = planKey.split('|');
        if (parts.length === 3) {
            const [sem, spec, mode] = parts;
            if (spec === 'Ogólne') {
                label = `Semestr ${sem} (${mode})`;
            } else {
                label = `Semestr ${sem} / ${spec} (${mode})`;
            }
        } else {
            label = planKey;
        }
        
        availablePlans.push({
          value,
          label: `${label} - ${reportContent.metadata?.manual ? 'plan ręczny, utworzono' : 'wygenerowano'} ${planDate}`,
          planId: row.id_plan,
          planKey: planKey,
          semesters: getSemesterNumbers(parts[0]),
          manual: Boolean(reportContent.metadata?.manual),
          date: row.data_utworzenia,
        });
      });
    });

    res.json(availablePlans);
  } catch (err) {
    console.error('Błąd pobierania listy planów:', err);
    res.status(500).json({ error: 'Błąd serwera podczas pobierania listy planów' });
  }
});

const parseStoredScenarioReport = (value) => {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const mapScenarioRow = (row, { includeSummary = true } = {}) => {
  const report = parseStoredScenarioReport(row.zawartosc);
  const summary = includeSummary ? summarizeReport(report) : undefined;
  let metadata = row.scenario_metadata;
  if (typeof metadata === 'string') {
    try {
      metadata = JSON.parse(metadata);
    } catch {
      metadata = null;
    }
  }
  return {
    id: row.id_plan,
    planId: row.id_plan,
    scenarioName: row.scenario_name || row.opis || `Plan #${row.id_plan}`,
    description: row.scenario_description || report?.scenario?.description || null,
    optimizationProfile: row.optimization_profile || report?.scenario?.optimizationProfile || 'balanced',
    optimizationProfileLabel: metadata?.optimizationProfileLabel || null,
    studyMode: row.study_mode || null,
    selectedSemesters: Array.isArray(row.selected_semesters) ? row.selected_semesters : [],
    createdAt: row.data_utworzenia,
    ...(includeSummary ? { summary } : {}),
  };
};

const SCENARIO_SELECT = `
  SELECT p.id_plan, p.data_utworzenia, p.opis, p.study_mode, p.selected_semesters,
         p.scenario_name, p.scenario_description, p.optimization_profile, p.scenario_metadata,
         r.zawartosc
  FROM plan p
  JOIN raport r ON p.id_plan = r.plan_id_fk
`;

router.get('/scenarios', async (req, res) => {
  try {
    const result = await pool.query(`${SCENARIO_SELECT} ORDER BY p.data_utworzenia DESC, p.id_plan DESC`);
    res.json(result.rows.map((row) => mapScenarioRow(row)));
  } catch (err) {
    console.error('Błąd pobierania scenariuszy planów:', err);
    res.status(500).json({ error: 'Błąd serwera podczas pobierania scenariuszy planów' });
  }
});

router.get('/scenarios/compare', async (req, res) => {
  try {
    let rawIds = [];
    if (typeof req.query.ids === 'string' && req.query.ids.trim()) {
      rawIds = req.query.ids.split(',');
    } else if (req.query.base != null && req.query.target != null) {
      rawIds = [req.query.base, req.query.target];
    }
    const uniqueIds = [...new Set(rawIds
      .map((value) => parseInt(String(value).trim(), 10))
      .filter((value) => Number.isInteger(value) && value > 0))];

    if (uniqueIds.length !== 2) {
      return res.status(400).json({ error: 'Podaj dokładnie dwa różne identyfikatory planów do porównania' });
    }

    const result = await pool.query(`${SCENARIO_SELECT} WHERE p.id_plan = ANY($1::int[])`, [uniqueIds]);
    const rowsById = new Map(result.rows.map((row) => [Number(row.id_plan), row]));
    const baseRow = rowsById.get(uniqueIds[0]);
    const targetRow = rowsById.get(uniqueIds[1]);
    if (!baseRow || !targetRow) {
      return res.status(404).json({ error: 'Nie znaleziono jednego z wybranych planów' });
    }

    const comparison = compareReports(parseStoredScenarioReport(baseRow.zawartosc), parseStoredScenarioReport(targetRow.zawartosc));
    return res.json({
      base: mapScenarioRow(baseRow, { includeSummary: false }),
      target: mapScenarioRow(targetRow, { includeSummary: false }),
      comparison,
    });
  } catch (err) {
    console.error('Błąd porównywania scenariuszy planów:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas porównywania scenariuszy planów' });
  }
});

router.get('/scenarios/:id', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowy ID scenariusza' });
    }
    const result = await pool.query(`${SCENARIO_SELECT} WHERE p.id_plan = $1 LIMIT 1`, [planId]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Nie znaleziono scenariusza planu' });
    }
    const row = result.rows[0];
    return res.json({
      ...mapScenarioRow(row),
      report: parseStoredScenarioReport(row.zawartosc),
    });
  } catch (err) {
    console.error('Błąd pobierania scenariusza planu:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas pobierania scenariusza planu' });
  }
});

router.put('/scenarios/:id', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowy ID scenariusza' });
    }
    const rawName = req.body?.scenarioName;
    const rawDescription = req.body?.scenarioDescription;
    if (rawName === undefined && rawDescription === undefined) {
      return res.status(400).json({ error: 'Podaj nazwę lub opis scenariusza' });
    }
    const scenarioName = rawName === undefined
      ? undefined
      : (String(rawName || '').trim().slice(0, 150) || null);
    const scenarioDescription = rawDescription === undefined
      ? undefined
      : (String(rawDescription || '').trim() || null);

    const result = await pool.query(
      `UPDATE plan
       SET scenario_name = CASE WHEN $1::boolean THEN $2 ELSE scenario_name END,
           scenario_description = CASE WHEN $3::boolean THEN $4 ELSE scenario_description END
       WHERE id_plan = $5
       RETURNING id_plan, scenario_name, scenario_description, data_utworzenia, opis, study_mode, selected_semesters, optimization_profile`,
      [
        scenarioName !== undefined,
        scenarioName ?? null,
        scenarioDescription !== undefined,
        scenarioDescription ?? null,
        planId,
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Nie znaleziono scenariusza planu' });
    }
    const row = result.rows[0];
    return res.json({
      id: row.id_plan,
      planId: row.id_plan,
      scenarioName: row.scenario_name || row.opis || `Plan #${row.id_plan}`,
      description: row.scenario_description,
      optimizationProfile: row.optimization_profile || 'balanced',
      createdAt: row.data_utworzenia,
    });
  } catch (err) {
    console.error('Błąd aktualizacji scenariusza planu:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas aktualizacji scenariusza planu' });
  }
});

router.get('/structured/:id', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    const requestedPlanKey = typeof req.query.planKey === 'string' ? req.query.planKey : null;
    if (isNaN(planId)) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
    }

    const reportRes = await pool.query(
      `SELECT zawartosc FROM raport WHERE plan_id_fk = $1`,
      [planId]
    );

    if (reportRes.rows.length > 0 && reportRes.rows[0].zawartosc) {
      const reportContent = parseReportContent(reportRes.rows[0].zawartosc);
      if (reportContent.results) {
        if (requestedPlanKey) {
          if (!Object.prototype.hasOwnProperty.call(reportContent.results, requestedPlanKey)) {
            return res.status(404).json({ error: 'Nie znaleziono wybranego wariantu planu' });
          }
          const variant = reportContent.results[requestedPlanKey];
          const entries = Array.isArray(variant?.plan) ? variant.plan : [];
          const planEntryIds = [...new Set(entries
            .map((entry) => toSafeInteger(entry.planEntryId))
            .filter((id) => id != null && id > 0))];
          const courseIds = [...new Set(entries
            .map((entry) => getPlanEntryZajeciaId(entry))
            .filter((id) => id != null && id > 0))];
          let lecturerByEntryId = new Map();
          let lecturerByCourseId = new Map();
          let studentIdsByCourseId = new Map();
          if (planEntryIds.length > 0 || courseIds.length > 0) {
            const lecturerResult = await pool.query(
              `SELECT pz.id_plan_zajec AS "planEntryId",
                      pz.zajecia_id AS "courseId",
                      pz.day_of_week AS day,
                      pz.start_time::text AS "startTime",
                      COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId",
                      COALESCE(
                        NULLIF(BTRIM(CONCAT_WS(
                          ' ',
                          NULLIF(BTRIM(w.tytul_naukowy), ''),
                          NULLIF(BTRIM(w.imie), ''),
                          NULLIF(BTRIM(w.nazwisko), '')
                        )), ''),
                        'Brak wykładowcy'
                      ) AS lecturer
               FROM plan_zajec pz
               JOIN zajecia z ON z.idzajecia = pz.zajecia_id
               JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
               LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, pr.wykladowca_id) = w.idwykladowca
               WHERE pz.plan_id = $1
                 AND (pz.id_plan_zajec = ANY($2::int[]) OR pz.zajecia_id = ANY($3::int[]))`,
              [planId, planEntryIds, courseIds]
            );
            lecturerByEntryId = new Map(lecturerResult.rows.map((entry) => [
              String(entry.planEntryId),
              entry,
            ]));
            lecturerResult.rows.forEach((entry) => {
              const rows = lecturerByCourseId.get(String(entry.courseId)) || [];
              rows.push(entry);
              lecturerByCourseId.set(String(entry.courseId), rows);
            });
            const studentResult = await pool.query(
              `SELECT ge.zajecia_id AS "courseId",
                      array_agg(DISTINCT ge.student_id) AS "studentIds"
               FROM grupa ge
               WHERE ge.zajecia_id = ANY($1::int[])
               GROUP BY ge.zajecia_id`,
              [courseIds]
            );
            studentIdsByCourseId = new Map(studentResult.rows.map((entry) => [
              String(entry.courseId),
              entry.studentIds || [],
            ]));
          }
          const enrichedVariant = {
            ...variant,
            plan: entries.map((entry) => {
              const entryId = toSafeInteger(entry.planEntryId);
              const courseId = getPlanEntryZajeciaId(entry);
              const courseEntries = courseId == null
                ? []
                : lecturerByCourseId.get(String(courseId)) || [];
              const reportStartTime = String(entry.startTime || entry.time || '')
                .split('-')[0].trim().slice(0, 5);
              const lecturer = (entryId == null ? null : lecturerByEntryId.get(String(entryId)))
                || courseEntries.find((row) => (
                  normalizePlanDay(row.day) === normalizePlanDay(entry.day)
                  && String(row.startTime).slice(0, 5) === reportStartTime
                ))
                || (courseEntries.length === 1 ? courseEntries[0] : null);
              return {
                ...entry,
                planEntryId: entry.planEntryId ?? lecturer?.planEntryId,
                lecturerId: entry.lecturerId ?? entry.wykladowca_id ?? lecturer?.lecturerId,
                lecturer: entry.lecturer && entry.lecturer !== 'Brak'
                  ? entry.lecturer
                  : lecturer?.lecturer ?? entry.lecturer,
                studentIds: entry.studentIds ?? studentIdsByCourseId.get(String(courseId)) ?? [],
              };
            }),
          };
          return res.json({ [requestedPlanKey]: enrichedVariant });
        }
        return res.json(reportContent.results);
      }
      return res.json(reportContent);
    }

    // Fallback: jeśli nie ma raportu, zbuduj płaski plan jak poprzednio
    const result = await pool.query(
      `SELECT
         pz.plan_id, pz.sala_id, pz.zajecia_id, pz.day_of_week,
         pz.start_time AS time_day, pz.end_time AS end_time_day,
         pr.nazwa AS przedmiot, pr.semestr, pr.tryb, z.typ,
         gd.nazwa AS grupa_nazwa
       FROM plan_zajec pz
       JOIN zajecia z ON pz.zajecia_id = z.idzajecia
       JOIN przedmiot pr ON z.przedmiot_id = pr.idprzedmiotu
       LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
       LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
       WHERE pz.plan_id = $1
       ORDER BY pz.day_of_week, pz.start_time`,
      [planId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje lub jest pusty' });
    }
    res.json({ 'plan': { plan: result.rows } });
  } catch (err) {
    console.error('Błąd pobierania planu strukturalnego:', err);
    res.status(500).json({ error: 'Błąd serwera podczas pobierania planu' });
  }
});

const planDayKeys = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

router.get('/:id/day-overrides', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  if (!planId) return res.status(400).json({ error: 'Nieprawidłowy ID planu' });

  try {
    const result = await pool.query(
      `SELECT id_plan_day_override, override_date, source_day
       FROM global_plan_day_overrides
       ORDER BY override_date`
    );
    res.json({
      overrides: result.rows.map((row) => ({
        id: row.id_plan_day_override,
        planId: null,
        planKey: null,
        date: formatPlanDateOnly(row.override_date),
        sourceDay: row.source_day,
      })),
    });
  } catch (err) {
    console.error('Błąd pobierania wyjątków dni planu:', err);
    res.status(500).json({ error: 'Błąd pobierania wyjątków dni planu' });
  }
});

router.post('/:id/day-overrides', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const { date, sourceDay } = req.body || {};
  if (!planId) return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || Number.isNaN(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    return res.status(400).json({ error: 'Podaj prawidłową datę' });
  }
  if (!planDayKeys.has(sourceDay)) {
    return res.status(400).json({ error: 'Wybierz prawidłowy dzień źródłowy' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO global_plan_day_overrides (override_date, source_day)
       VALUES ($1, $2)
       ON CONFLICT (override_date)
       DO UPDATE SET source_day = EXCLUDED.source_day
       RETURNING id_plan_day_override, override_date, source_day`,
      [date, sourceDay]
    );
    const row = result.rows[0];
    res.status(201).json({
      override: {
        id: row.id_plan_day_override,
        planId: null,
        planKey: null,
        date: formatPlanDateOnly(row.override_date),
        sourceDay: row.source_day,
      },
    });
  } catch (err) {
    console.error('Błąd zapisywania wyjątku dnia planu:', err);
    res.status(500).json({ error: 'Błąd zapisywania wyjątku dnia planu' });
  }
});

router.delete('/:id/day-overrides/:overrideId', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const overrideId = toSafeInteger(req.params.overrideId);
  if (!planId || !overrideId) return res.status(400).json({ error: 'Nieprawidłowy ID planu lub wyjątku' });

  try {
    const result = await pool.query(
      'DELETE FROM global_plan_day_overrides WHERE id_plan_day_override = $1 RETURNING id_plan_day_override',
      [overrideId]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Nie znaleziono wyjątku dnia' });
    res.json({ success: true });
  } catch (err) {
    console.error('Błąd usuwania wyjątku dnia planu:', err);
    res.status(500).json({ error: 'Błąd usuwania wyjątku dnia planu' });
  }
});

router.post('/:id/check-conflicts', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey : '';

  if (planId == null || !planKey || planKey.length > 200) {
    return res.status(400).json({ error: 'Nieprawidłowy plan lub wariant do sprawdzenia.' });
  }

  try {
    const targetResult = await pool.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1',
      [planId]
    );
    if (!targetResult.rows[0]?.zawartosc) {
      return res.status(404).json({ error: 'Nie znaleziono raportu planu.' });
    }

    const report = parseReportContent(targetResult.rows[0].zawartosc);
    const normalizeVariantKey = (value) => String(value || '')
      .replace(/[Ł]/g, 'L')
      .replace(/[ł]/g, 'l')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .trim()
      .toLowerCase();
    const resultKeys = Object.keys(report.results || {});
    const matchedVariantKey = resultKeys.find((key) => key === planKey)
      || resultKeys.find((key) => normalizeVariantKey(key) === normalizeVariantKey(planKey))
      || (resultKeys.length === 1 ? resultKeys[0] : '');
    const targetVariants = planKey === '__all__'
      ? Object.entries(report.results || {})
      : matchedVariantKey
        ? [[matchedVariantKey, report.results?.[matchedVariantKey]]]
        : [];
    if (targetVariants.length === 0) {
      return res.status(404).json({ error: 'Nie znaleziono wybranego wariantu planu.' });
    }

    const activePlansResult = await pool.query(
      `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
       FROM plan p
       JOIN raport r ON r.plan_id_fk = p.id_plan
       ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
    );
    const activeSelections = getCurrentPlanSelections(activePlansResult.rows);
    const activePlanIds = [...new Set([
      planId,
      ...activeSelections.map((selection) => Number(selection.planId))
        .filter(Number.isSafeInteger),
    ])];
    const activeReportEntries = activeSelections.flatMap((selection) => (
      selection.report.results?.[selection.planKey]?.plan || []
    ).map((entry) => ({
      ...entry,
      planId: selection.planId,
      semester: entry.semester ?? selection.semester,
      studyMode: entry.studyMode ?? selection.studyMode,
      specialization: entry.specialization ?? selection.specialization,
    })));
    const targetPlanScheduleEntries = await getCurrentPlanScheduleEntries(pool, [planId]);
    const conflicts = [];
    const seen = new Set();
    let checkedEntries = 0;
    for (const [variantKey, variant] of targetVariants) {
      const variantEntries = Array.isArray(variant?.plan) ? variant.plan : [];
      const planKeyParts = variantKey.split('|');
      const semester = variantEntries.find((entry) => entry.semester != null)?.semester
        ?? getSemesterNumbers(planKeyParts[0]);
      const studyMode = variantEntries.find((entry) => entry.studyMode != null)?.studyMode
        ?? planKeyParts.find((part) => ['ST', 'STAC', 'NST', 'NSTAC'].includes(String(part).toUpperCase()))
        ?? 'STAC';
      const specialization = variantEntries.find((entry) => entry.specialization != null)?.specialization
        ?? variantEntries.find((entry) => entry.specjalnosc != null)?.specjalnosc
        ?? planKeyParts.slice(1).find((part) => !['ST', 'STAC', 'NST', 'NSTAC'].includes(String(part).toUpperCase()))
        ?? '';
      const reportEntries = variantEntries.map((variantEntry) => ({
        ...variantEntry,
        planId,
        semester: variantEntry.semester ?? variantEntry.semesters ?? semester,
        studyMode: variantEntry.studyMode ?? studyMode,
        specialization: variantEntry.specialization ?? variantEntry.specjalnosc ?? specialization,
      }));

      for (const entry of variantEntries) {
        checkedEntries += 1;
        const entryCourseId = getPlanEntryZajeciaId(entry);
        const entryStartTime = String(entry.startTime || entry.time || '')
          .split('-')[0].trim().slice(0, 5);
        const scheduleEntry = targetPlanScheduleEntries.find((scheduled) => (
          (entry.planEntryId != null
            && Number(scheduled.planEntryId) === Number(entry.planEntryId))
          || (entryCourseId != null
            && Number(scheduled.courseId) === Number(entryCourseId)
            && normalizePlanDay(scheduled.day) === normalizePlanDay(entry.day)
            && String(scheduled.startTime).slice(0, 5) === entryStartTime)
        ));
        const candidate = {
          ...scheduleEntry,
          ...entry,
          planId,
          planEntryId: entry.planEntryId ?? scheduleEntry?.planEntryId,
          day: entry.day ?? scheduleEntry?.day,
          time: entry.time
            ?? scheduleEntry?.time
            ?? (entry.startTime && entry.endTime
              ? `${entry.startTime} - ${entry.endTime}`
              : ''),
          semester: entry.semester ?? entry.semesters ?? semester,
          studyMode: entry.studyMode ?? studyMode,
          specialization: entry.specialization ?? entry.specjalnosc ?? specialization,
          lecturerId: entry.lecturerId ?? entry.wykladowca_id ?? scheduleEntry?.lecturerId,
          roomId: entry.roomId ?? entry.sala_id ?? scheduleEntry?.roomId,
          room: entry.room ?? entry.sala ?? scheduleEntry?.room,
          group: entry.group ?? entry.groups ?? scheduleEntry?.groups,
          groups: entry.groups ?? entry.group ?? scheduleEntry?.groups,
          sourceDay: entry.day,
          sourceStartTime: String(entry.time || entry.startTime || '').split('-')[0].trim(),
        };
        const entryConflicts = await findScheduleConflictsInCurrentPlans(pool, {
          planId,
          candidate,
          reportEntries: [...activeReportEntries, ...reportEntries],
          planIds: activePlanIds,
          ignoreMatchingCourse: false,
        });
        entryConflicts.forEach((conflict) => {
          const candidateEntryKey = candidate.planEntryId ?? candidate.courseId ?? candidate.sourceId;
          const key = [
            variantKey,
            candidateEntryKey ?? '',
            conflict.planId ?? '',
            conflict.entryId ?? conflict.courseId ?? '',
            conflict.day ?? '',
            conflict.time ?? '',
            (conflict.resources || []).join(','),
          ].join('|');
          if (seen.has(key)) return;
          seen.add(key);
          conflicts.push({
            ...conflict,
            id: key,
            conflictPlanEntryId: conflict.planEntryId ?? conflict.entryId ?? null,
            candidatePlanKey: variantKey,
            candidatePlanEntryId: candidate.planEntryId,
            candidateCourseId: candidate.courseId ?? candidate.sourceId,
            candidateEntryKey,
            candidateName: candidate.fullName || candidate.name || 'Zajęcia',
            candidateDay: candidate.day,
            candidateTime: candidate.time || `${candidate.startTime} - ${candidate.endTime}`,
            candidateRoom: candidate.room || candidate.sala || null,
            candidateGroups: candidate.group ?? candidate.groups ?? null,
            left: candidate,
            right: conflict,
          });
        });

      }
    }

    return res.json({
      checkedEntries,
      summary: {
        critical: conflicts.filter((conflict) => conflict.severity === 'critical').length,
        warnings: conflicts.filter((conflict) => conflict.severity === 'warning').length,
      },
      conflicts,
    });
  } catch (error) {
    console.error('Błąd sprawdzania kolizji planu:', error);
    return res.status(500).json({ error: 'Nie udało się sprawdzić kolizji planu.' });
  }
});

router.post('/:id/conflict-resolutions', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const planKey = req.body?.planKey;
  const candidateEntryKey = req.body?.candidateEntryKey;
  const requestedPlanEntryId = req.body?.candidatePlanEntryId == null
    ? null
    : toSafeInteger(req.body.candidatePlanEntryId);
  const requestedCourseId = req.body?.candidateCourseId == null
    ? null
    : toSafeInteger(req.body.candidateCourseId);
  const candidateDay = req.body?.candidateDay;
  const candidateStartTime = req.body?.candidateStartTime;
  if (planId == null || typeof planKey !== 'string' || !planKey || planKey === '__all__'
    || (typeof candidateEntryKey !== 'string' && typeof candidateEntryKey !== 'number')
    || String(candidateEntryKey).length > 100
    || (req.body?.candidatePlanEntryId != null && requestedPlanEntryId == null)
    || (req.body?.candidateCourseId != null && requestedCourseId == null)
    || (candidateDay != null && typeof candidateDay !== 'string')
    || (candidateStartTime != null && !/^\d{2}:\d{2}$/.test(candidateStartTime))) {
    return res.status(400).json({ error: 'Wybierz pojedynczy wariant planu i zajęcia do rozwiązania konfliktu.' });
  }

  try {
    const [targetResult, plansResult] = await Promise.all([
      pool.query('SELECT zawartosc FROM raport WHERE plan_id_fk = $1', [planId]),
      pool.query(
        `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
         FROM plan p JOIN raport r ON r.plan_id_fk = p.id_plan
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
      ),
    ]);
    if (!targetResult.rows[0]?.zawartosc) {
      return res.status(404).json({ error: 'Nie znaleziono raportu planu.' });
    }

    const report = parseReportContent(targetResult.rows[0].zawartosc);
    const variant = report.results?.[planKey];
    if (!variant) {
      return res.status(404).json({ error: 'Nie znaleziono wybranego wariantu planu.' });
    }
    const variantEntries = Array.isArray(variant.plan) ? variant.plan : [];
    const candidateEntryId = requestedPlanEntryId
      ?? (requestedCourseId == null ? toSafeInteger(candidateEntryKey) : null);
    let candidateEntry = candidateEntryId == null
      ? null
      : variantEntries.find((entry) => toSafeInteger(entry.planEntryId) === candidateEntryId);
    if (!candidateEntry && candidateEntryId != null) {
      const scheduleEntryResult = await pool.query(
        `SELECT pz.id_plan_zajec AS "planEntryId",
                pz.zajecia_id AS "courseId",
                pz.day_of_week AS day,
                pz.start_time::text AS "startTime"
         FROM plan_zajec pz
         WHERE pz.plan_id = $1 AND pz.id_plan_zajec = $2`,
        [planId, candidateEntryId]
      );
      const scheduleEntry = scheduleEntryResult.rows[0];
      if (scheduleEntry) {
        const sameCourseEntries = variantEntries.filter((entry) => (
          getPlanEntryZajeciaId(entry) === Number(scheduleEntry.courseId)
        ));
        const matchingReportEntries = sameCourseEntries.filter((entry) => (
          normalizePlanDay(entry.day) === normalizePlanDay(scheduleEntry.day)
          && String(entry.startTime || entry.time || '')
            .split('-')[0].trim().slice(0, 5) === String(scheduleEntry.startTime).slice(0, 5)
        ));
        const matchingReportEntry = matchingReportEntries.length === 1
          ? matchingReportEntries[0]
          : sameCourseEntries.length === 1 ? sameCourseEntries[0] : null;
        if (matchingReportEntry) {
          candidateEntry = {
            ...matchingReportEntry,
            planEntryId: scheduleEntry.planEntryId,
          };
        }
      }
    }
    if (!candidateEntry) {
      const courseId = requestedCourseId
        ?? (requestedPlanEntryId == null ? toSafeInteger(candidateEntryKey) : null);
      if (courseId != null) {
      const sameCourseEntries = variantEntries.filter((entry) => (
        Number(getPlanEntryZajeciaId(entry)) === courseId
      ));
      const locationMatches = sameCourseEntries.filter((entry) => (
        (!candidateDay || normalizePlanDay(entry.day) === normalizePlanDay(candidateDay))
        && (!candidateStartTime || String(entry.startTime || entry.time || '')
          .split('-')[0].trim().slice(0, 5) === candidateStartTime)
      ));
      candidateEntry = locationMatches.length === 1
        ? locationMatches[0]
        : sameCourseEntries.length === 1 ? sameCourseEntries[0] : null;
      }
    }
    if (!candidateEntry) {
      return res.status(404).json({ error: 'Nie znaleziono zajęć w wybranym wariancie planu.' });
    }

    const planKeyParts = planKey.split('|');
    const planKeyMode = planKeyParts.slice(1).find((part) => (
      ['ST', 'STAC', 'NST', 'NSTAC'].includes(String(part).trim().toUpperCase())
    ));
    const planKeySpecialization = planKeyParts.slice(1).find((part) => part !== planKeyMode) || '';
    const candidateCourseId = getPlanEntryZajeciaId(candidateEntry);
    const lecturerResult = candidateEntry.lecturerId != null || candidateEntry.wykladowca_id != null
      ? { rows: [] }
      : candidateCourseId == null
        ? { rows: [] }
        : await pool.query(
          `SELECT COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId"
           FROM zajecia z
           JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
           WHERE z.idzajecia = $1`,
          [candidateCourseId]
        );
    const candidate = {
      ...candidateEntry,
      planId,
      lecturerId: candidateEntry.lecturerId
        ?? candidateEntry.wykladowca_id
        ?? lecturerResult.rows[0]?.lecturerId,
      semester: candidateEntry.semester ?? getSemesterNumbers(planKeyParts[0]),
      studyMode: candidateEntry.studyMode ?? planKeyMode ?? 'STAC',
      specialization: candidateEntry.specialization ?? candidateEntry.specjalnosc ?? planKeySpecialization,
    };
    const currentSelections = getCurrentPlanSelections(plansResult.rows);
    const reportEntries = currentSelections.flatMap((selection) => (
      selection.report.results?.[selection.planKey]?.plan || []
    ).map((entry) => ({
      ...entry,
      planId: selection.planId,
      semester: entry.semester ?? selection.semester,
      studyMode: entry.studyMode ?? selection.studyMode,
    })));
    const targetVariantEntries = (variant.plan || []).map((entry) => ({
      ...entry,
      planId,
      semester: entry.semester ?? candidate.semester,
      studyMode: entry.studyMode ?? candidate.studyMode,
    }));
    const activePlanIds = [
      planId,
      ...currentSelections.map((selection) => Number(selection.planId)),
    ];
    const databaseEntries = await getCurrentPlanScheduleEntries(pool, activePlanIds);
    const scheduleEntries = mergePlanScheduleEntries(
      reportEntries,
      targetVariantEntries,
      databaseEntries
    );
    const availabilityRows = await getLecturerAvailabilityRows(pool, candidate.lecturerId);
    const suggestions = getOpenSlotSuggestions(candidate, scheduleEntries, availabilityRows, {
      limit: 500,
      ignoreLecturerAvailability: true,
    });
    return res.json({ suggestions });
  } catch (error) {
    console.error('Błąd wyszukiwania propozycji rozwiązania konfliktu:', error);
    return res.status(500).json({ error: 'Nie udało się znaleźć bezpiecznych propozycji zmiany terminu.' });
  }
});

router.put('/:id/move', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const reportCourseId = req.body?.courseId;
  const courseId = getPlanEntryZajeciaId({ courseId: reportCourseId });
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const validateConflictResolution = req.body?.validateConflictResolution === true;
  const requestedPlanKey = req.body?.planKey;
  const sourceLane = Number.isSafeInteger(Number(req.body?.sourceLane)) && Number(req.body?.sourceLane) >= 0
    ? Number(req.body.sourceLane)
    : null;
  const targetLane = Number.isSafeInteger(Number(req.body?.targetLane)) && Number(req.body?.targetLane) >= 0
    ? Number(req.body.targetLane)
    : null;
  const effectiveLane = targetLane ?? sourceLane;
  const { day, startTime, previousDay, previousStartTime } = req.body || {};
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  const timeMatch = typeof startTime === 'string' ? startTime.match(/^(\d{2}):(\d{2})$/) : null;

  if (planId == null || (courseId == null && planEntryId == null)
    || (req.body?.planEntryId != null && planEntryId == null)
    || (validateConflictResolution
      && (typeof requestedPlanKey !== 'string' || !requestedPlanKey || requestedPlanKey === '__all__'))
    || !allowedDays.includes(day) || !timeMatch) {
    return res.status(400).json({ error: 'Nieprawidłowe dane przenoszonych zajęć' });
  }

  const startMinutes = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
  if (Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59) {
    return res.status(400).json({ error: 'Nieprawidłowa godzina rozpoczęcia' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entryResult = await client.query(
      `SELECT pz.id_plan_zajec, pz.day_of_week, pz.start_time, pz.end_time,
              pz.sala_id AS "roomId",
              pz.zajecia_id AS "courseId",
              pr.semestr AS semester,
              pr.tryb AS "studyMode",
              pr.specjalnosc AS specialization,
              z.typ AS type,
              COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId",
              z.grupa AS "groupId", z.data_rozpoczecia, z.data_zakonczenia,
              z.tydzien_od, z.tydzien_do, z.cykl_tygodniowy,
              (SELECT array_agg(DISTINCT gd.nazwa)
               FROM zajecia_grupy zg
               JOIN grupy_dziekanskie gd ON gd.id_grupy = zg.grupa_id
               WHERE zg.zajecia_id = z.idzajecia) AS groups
       FROM plan_zajec pz
       JOIN zajecia z ON z.idzajecia = pz.zajecia_id
       JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
       WHERE pz.plan_id = $1
         AND (pz.zajecia_id = $2 OR ($3::int IS NOT NULL AND pz.id_plan_zajec = $3::int))
       FOR UPDATE OF pz`,
      [planId, courseId, planEntryId]
    );

    if (entryResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono zajęć w tym planie' });
    }
    const toMinutes = (value) => {
      const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
      return hours * 60 + minutes;
    };
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    const reportContent = reportResult.rows[0]?.zawartosc
      ? parseReportContent(reportResult.rows[0].zawartosc)
      : null;
    const reportEntries = Object.values(reportContent?.results || {})
      .flatMap((variant) => Array.isArray(variant?.plan) ? variant.plan : []);
    const getReportEntryStartTime = (entry) => String(entry?.time || entry?.startTime || '')
      .split('-')[0].trim().slice(0, 5);
    const matchesReportEntryCourse = (entry, targetCourseId) => (
      getPlanEntryZajeciaId(entry) != null
      && getPlanEntryZajeciaId(entry) === Number(targetCourseId)
    );
    const reportEntry = reportEntries.find((entry) => (
      planEntryId != null && Number(entry.planEntryId) === planEntryId
    )) || (() => {
      const locationMatches = reportEntries.filter((entry) => (
        matchesReportEntryCourse(entry, courseId)
        && (!previousDay || normalizePlanDay(entry.day) === normalizePlanDay(previousDay))
        && (!previousStartTime || getReportEntryStartTime(entry) === previousStartTime)
      ));
      return locationMatches.length === 1 ? locationMatches[0] : null;
    })();
    const priorStart = previousStartTime || getReportEntryStartTime(reportEntry);
    const exactRows = planEntryId != null
      ? entryResult.rows.filter((row) => Number(row.id_plan_zajec) === planEntryId)
      : [];
    const locationRows = entryResult.rows.filter((row) => (
      (!priorStart || String(row.start_time).slice(0, 5) === priorStart)
        && (!previousDay || normalizePlanDay(row.day_of_week) === normalizePlanDay(previousDay))
    ));
    const matchingRows = exactRows.length === 1
      ? exactRows
      : locationRows.length === 1
        ? locationRows
        : exactRows.length > 0
          ? exactRows
          : entryResult.rows.length === 1
            ? entryResult.rows
            : [];
    if (matchingRows.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie można jednoznacznie wskazać przenoszonych zajęć' });
    }

    const duration = toMinutes(matchingRows[0].end_time) - toMinutes(matchingRows[0].start_time);
    if (!Number.isFinite(duration) || duration <= 0 || startMinutes + duration > 24 * 60) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Przeniesienie wykracza poza zakres doby' });
    }
    const formatTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

    const newStart = formatTime(startMinutes);
    const newEnd = formatTime(startMinutes + duration);
    const selectedEntry = matchingRows[0];
    const sourceDay = selectedEntry.day_of_week;
    const sourceStartTime = String(selectedEntry.start_time).slice(0, 5);
    const matchesReportSourceLocation = (entry) => (
      matchesReportEntryCourse(entry, selectedEntry.courseId)
      && normalizePlanDay(entry.day) === normalizePlanDay(sourceDay)
      && getReportEntryStartTime(entry) === sourceStartTime
    );
    const selectedReportEntry = reportEntry || reportEntries.find(matchesReportSourceLocation) || null;
    const reportMetadata = reportContent?.metadata || {};
    if (validateConflictResolution) {
      const selectedVariant = reportContent?.results?.[requestedPlanKey];
      const variantEntries = Array.isArray(selectedVariant?.plan) ? selectedVariant.plan : [];
      const sameCourseEntries = variantEntries.filter((entry) => (
        matchesReportEntryCourse(entry, selectedEntry.courseId)
      ));
      const selectedVariantEntry = variantEntries.find((entry) => (
        Number(entry.planEntryId) === Number(selectedEntry.id_plan_zajec)
      )) || sameCourseEntries.find(matchesReportSourceLocation)
        || (sameCourseEntries.length === 1 ? sameCourseEntries[0] : null);
      if (!selectedVariantEntry) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Nie znaleziono zajęć w wybranym wariancie planu.' });
      }

      const activePlanResult = await client.query(
        `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
         FROM plan p JOIN raport r ON r.plan_id_fk = p.id_plan
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
      );
      const activeSelections = getCurrentPlanSelections(activePlanResult.rows);
      const activeScheduleEntries = [
        ...activeSelections.flatMap((selection) => (
          selection.report.results?.[selection.planKey]?.plan || []
        ).map((entry) => ({
          ...entry,
          planId: selection.planId,
          semester: entry.semester ?? selection.semester,
          studyMode: entry.studyMode ?? selection.studyMode,
        }))),
        ...(selectedVariant.plan || []).map((entry) => ({
          ...entry,
          planId,
          semester: entry.semester ?? selectedVariantEntry.semester ?? selectedEntry.semester,
          studyMode: entry.studyMode ?? selectedVariantEntry.studyMode ?? selectedEntry.studyMode,
        })),
      ];
      const activePlanIds = [
        planId,
        ...activeSelections.map((selection) => Number(selection.planId)),
      ];
      const databaseEntries = await getCurrentPlanScheduleEntries(client, activePlanIds);
      const scheduleEntries = mergePlanScheduleEntries(activeScheduleEntries, databaseEntries);
      const moveCandidate = {
        ...selectedVariantEntry,
        ...selectedEntry,
        planId,
        planEntryId: selectedEntry.id_plan_zajec,
        semester: selectedVariantEntry.semester ?? selectedEntry.semester,
        studyMode: selectedVariantEntry.studyMode ?? selectedEntry.studyMode,
        specialization: selectedVariantEntry.specialization ?? selectedEntry.specialization,
        sourceDay,
        sourceStartTime,
      };
      const availabilityRows = await getLecturerAvailabilityRows(client, selectedEntry.lecturerId);
      const validation = inspectMoveResolution(moveCandidate, scheduleEntries, availabilityRows, {
        day,
        startTime: newStart,
        endTime: newEnd,
      }, {
        ignoreLecturerAvailability: true,
      });
      if (!validation.allowed) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: validation.reason || 'Wybrany termin nie jest już dostępny.',
        });
      }
    }

    const isCommonCourse = getSharedPlanSpecializations(
      selectedEntry.semester,
      selectedEntry.specialization,
      selectedEntry.type
    ).length > 0;
    await client.query(
      `UPDATE plan_zajec
       SET day_of_week = $3, start_time = $4::time, end_time = $5::time
       WHERE id_plan_zajec = $1 AND plan_id = $2`,
      [matchingRows[0].id_plan_zajec, planId, day, newStart, newEnd]
    );

    if (!reportContent) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Raport planu nie zawiera danych do aktualizacji' });
    }

    let entryUpdated = false;
    Object.values(reportContent.results || {}).forEach((variant) => {
      if (!Array.isArray(variant?.plan)) return;
      variant.plan.forEach((entry) => {
        const matchesEntry = planEntryId != null
          ? Number(entry.planEntryId) === planEntryId || matchesReportSourceLocation(entry)
          : matchesReportSourceLocation(entry);
        if (!matchesEntry) return;
        entry.day = day;
        entry.time = `${newStart} - ${newEnd}`;
        delete entry.manualOrderKey;
        delete entry.manualOrder;
        if (effectiveLane != null) {
          entry.manualLane = effectiveLane;
        } else {
          delete entry.manualLane;
        }
        entryUpdated = true;
      });
    });

    if (!entryUpdated) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }

    if (!reportMetadata.manual) {
      Object.values(reportContent.results || {}).forEach((variant) => {
        if (variant?.stats) {
          variant.stats = calculateGeneratedPlanSoftStats(variant.stats, variant.plan || []);
        }
      });
    }

    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );

    if (isCommonCourse && selectedReportEntry) {
      await synchronizeSharedLecture(client, {
        sourcePlanId: planId,
        sourceEntry: {
          ...selectedReportEntry,
          day,
          time: `${newStart} - ${newEnd}`,
          roomId: selectedEntry.roomId,
        },
        semester: String(reportMetadata.semester || ''),
        studyMode: normalizePlanStudyMode(reportMetadata.studyMode),
        sourceSpecialization: reportMetadata.specialization,
      });
    }

    await client.query('COMMIT');
    return res.json({
      message: 'Zajęcia zostały przeniesione',
      day,
      time: `${newStart} - ${newEnd}`,
      manualLane: effectiveLane,
      synchronized: isCommonCourse,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd przenoszenia zajęć w planie:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas przenoszenia zajęć' });
  } finally {
    client.release();
  }
});

router.put(['/:id/swap', '/:id/move-together'], async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const randomizeBlocker = req.body?.randomizeBlocker === true;
  const preventParallel = false;
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  const requestedDestinations = Array.isArray(req.body?.destinations)
    ? req.body.destinations.map((destination) => ({
      day: destination?.day,
      startTime: destination?.startTime,
    }))
    : null;
  const requestedEntries = Array.isArray(req.body?.planEntryIds)
    ? req.body.planEntryIds.map((id) => ({ planEntryId: toSafeInteger(id) }))
    : Array.isArray(req.body?.entries)
      ? req.body.entries.map((entry) => ({
        planEntryId: entry?.planEntryId == null ? null : toSafeInteger(entry.planEntryId),
        courseId: entry?.planEntryId == null ? getPlanEntryZajeciaId(entry) : null,
        day: entry?.day,
        startTime: entry?.startTime,
      }))
      : [];
  const idsAreValid = requestedEntries.length === 2
    && requestedEntries.every((entry) => (
      entry.planEntryId == null || entry.planEntryId > 0
    ))
    && requestedEntries.every((entry) => entry.planEntryId != null || entry.courseId == null || entry.courseId > 0)
    && requestedEntries.every((entry) => entry.planEntryId != null || (
      entry.courseId != null && allowedDays.includes(entry.day)
      && typeof entry.startTime === 'string' && /^\d{2}:\d{2}$/.test(entry.startTime)
    ))
    && !(requestedEntries[0].planEntryId != null
      && requestedEntries[0].planEntryId === requestedEntries[1].planEntryId)
    && !(requestedEntries.every((entry) => entry.planEntryId == null)
      && requestedEntries[0].courseId === requestedEntries[1].courseId
      && normalizePlanDay(requestedEntries[0].day) === normalizePlanDay(requestedEntries[1].day)
      && requestedEntries[0].startTime === requestedEntries[1].startTime);
  const isValidDestination = (destination) => (
    allowedDays.includes(destination.day)
    && typeof destination.startTime === 'string'
    && /^\d{2}:\d{2}$/.test(destination.startTime)
    && Number(destination.startTime.slice(0, 2)) <= 23
    && Number(destination.startTime.slice(3, 5)) <= 59
  );
  const destinationsAreValid = randomizeBlocker
    ? requestedDestinations?.length === 1 && requestedDestinations.every(isValidDestination)
    : requestedDestinations == null
      || (requestedDestinations.length === 2 && requestedDestinations.every(isValidDestination));
  if (planId == null || !idsAreValid || !destinationsAreValid) {
    return res.status(400).json({
      error: requestedDestinations
        ? 'Nieprawidłowe dane jednoczesnego przeniesienia zajęć'
        : 'Nieprawidłowe dane zajęć do zamiany',
    });
  }
  const requestedPlanEntryIds = requestedEntries
    .map((entry) => entry.planEntryId)
    .filter((id) => id != null);
  const requestedCourseIds = requestedEntries
    .map((entry) => entry.courseId)
    .filter((id) => id != null);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entriesResult = await client.query(
      `SELECT pz.id_plan_zajec, pz.day_of_week, pz.start_time, pz.end_time,
              pz.sala_id AS "roomId",
              pz.zajecia_id AS "courseId",
              pr.semestr AS semester,
              pr.tryb AS "studyMode",
              pr.specjalnosc AS specialization,
              z.typ AS type,
              COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId",
              z.grupa AS "groupId", z.data_rozpoczecia, z.data_zakonczenia,
              z.tydzien_od, z.tydzien_do, z.cykl_tygodniowy,
              (SELECT array_agg(DISTINCT gd.nazwa)
               FROM zajecia_grupy zg
               JOIN grupy_dziekanskie gd ON gd.id_grupy = zg.grupa_id
               WHERE zg.zajecia_id = z.idzajecia) AS groups
       FROM plan_zajec pz
       JOIN zajecia z ON z.idzajecia = pz.zajecia_id
       JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
       WHERE pz.plan_id = $1
         AND (pz.id_plan_zajec = ANY($2::int[]) OR pz.zajecia_id = ANY($3::int[]))
       FOR UPDATE OF pz`,
      [planId, requestedPlanEntryIds, requestedCourseIds]
    );
    const matchesRequestedEntry = (row, requested) => {
      if (requested.planEntryId != null
        && Number(row.id_plan_zajec) === requested.planEntryId) return true;
      return requested.courseId != null
        && Number(row.courseId) === requested.courseId
        && normalizePlanDay(row.day_of_week) === normalizePlanDay(requested.day)
        && String(row.start_time).slice(0, 5) === requested.startTime;
    };
    const matchedEntries = requestedEntries.map((requested) => (
      entriesResult.rows.filter((row) => matchesRequestedEntry(row, requested))
    ));
    if (matchedEntries.some((matches) => matches.length !== 1)
      || Number(matchedEntries[0]?.[0]?.id_plan_zajec) === Number(matchedEntries[1]?.[0]?.id_plan_zajec)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie można jednoznacznie wskazać obu zajęć do zamiany' });
    }
    const [first, second] = matchedEntries.map((matches) => matches[0]);
    const planEntryIds = [Number(first.id_plan_zajec), Number(second.id_plan_zajec)];

    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Raport planu nie zawiera danych do aktualizacji' });
    }
    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    const reportEntries = Object.values(reportContent?.results || {})
      .flatMap((variant) => Array.isArray(variant?.plan) ? variant.plan : []);
    const matchesReportEntry = (entry, row, requested) => {
      if (toSafeInteger(entry.planEntryId) === Number(row.id_plan_zajec)) return true;
      const entryTime = String(entry.time || '');
      return Number(getPlanEntryZajeciaId(entry)) === Number(row.courseId)
        && normalizePlanDay(entry.day) === normalizePlanDay(requested.day)
        && entryTime.startsWith(requested.startTime);
    };
    const reportEntryById = new Map();
    requestedEntries.forEach((requested, index) => {
      const row = matchedEntries[index][0];
      const matchingReportEntries = reportEntries.filter((entry) => (
        matchesReportEntry(entry, row, requested)
      ));
      if (matchingReportEntries.length > 0) {
        reportEntryById.set(Number(row.id_plan_zajec), matchingReportEntries[0]);
      }
    });
    if (planEntryIds.some((id) => !reportEntryById.has(id))) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie znaleziono obu zajęć w raporcie planu' });
    }

    const toMinutes = (value) => {
      const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
      return hours * 60 + minutes;
    };
    const formatTime = (minutes) => (
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    );
    const destinations = [
      { entry: first, target: second, requested: requestedDestinations?.[0] },
      { entry: second, target: first, requested: requestedDestinations?.[1] },
    ].map(({ entry, target, requested }) => {
      const duration = toMinutes(entry.end_time) - toMinutes(entry.start_time);
      const day = requested?.day || target.day_of_week;
      const start = toMinutes(requested?.startTime || target.start_time);
      return {
        entry,
        day,
        startTime: formatTime(start),
        endTime: formatTime(start + duration),
        duration,
      };
    });
    if (destinations.some(({ duration, endTime }) => (
      !Number.isFinite(duration) || duration <= 0 || toMinutes(endTime) > 24 * 60
    ))) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: requestedDestinations
          ? 'Jednoczesne przeniesienie wykracza poza zakres doby'
          : 'Zamiana wykracza poza zakres doby',
      });
    }

    if (requestedDestinations) {
      const activePlanResult = await client.query(
        `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
         FROM plan p
         JOIN raport r ON r.plan_id_fk = p.id_plan
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
      );
      const activeSelections = getCurrentPlanSelections(activePlanResult.rows);
      const activePlanIds = [...new Set([
        planId,
        ...activeSelections.map((selection) => Number(selection.planId)),
      ])];
      const activeReportEntries = activeSelections.flatMap((selection) => (
        selection.report.results?.[selection.planKey]?.plan || []
      ).map((reportEntry) => ({
        ...reportEntry,
        planId: selection.planId,
        semester: reportEntry.semester ?? selection.semester,
        studyMode: reportEntry.studyMode ?? selection.studyMode,
      })));
      const databaseEntries = await getCurrentPlanScheduleEntries(client, activePlanIds);
      const movedEntryIds = new Set(planEntryIds.map(String));
      const isMovedEntry = (scheduleEntry) => {
        if (String(scheduleEntry.planId) !== String(planId)) return false;
        if (scheduleEntry.planEntryId != null
          && movedEntryIds.has(String(scheduleEntry.planEntryId))) return true;
        return destinations.some(({ entry }) => {
          const entryStartTime = String(scheduleEntry.startTime || scheduleEntry.time || '')
            .split('-')[0].trim().slice(0, 5);
          return Number(getPlanEntryZajeciaId(scheduleEntry)) === Number(entry.courseId)
            && normalizePlanDay(scheduleEntry.day) === normalizePlanDay(entry.day_of_week)
            && entryStartTime === String(entry.start_time).slice(0, 5);
        });
      };
      const unaffectedEntries = mergePlanScheduleEntries(
        activeReportEntries,
        databaseEntries
      ).filter((scheduleEntry) => !isMovedEntry(scheduleEntry));
      if (randomizeBlocker) {
        const movingDestination = destinations[0];
        const blocker = destinations[1].entry;
        const blockerAvailabilityRows = await getLecturerAvailabilityRows(client, blocker.lecturerId);
        const blockerCandidate = {
          ...blocker,
          planId,
          planEntryId: blocker.id_plan_zajec,
          day: blocker.day_of_week,
          time: `${String(blocker.start_time).slice(0, 5)} - ${String(blocker.end_time).slice(0, 5)}`,
        };
        if (!hasDeclaredAvailability(blockerCandidate, blockerAvailabilityRows)) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: 'Blokujący prowadzący nie zgłosił dostępnych godzin do losowego rozmieszczenia.',
          });
        }

        const projectedMovingEntry = {
          ...movingDestination.entry,
          planId,
          planEntryId: movingDestination.entry.id_plan_zajec,
          day: movingDestination.day,
          time: `${movingDestination.startTime} - ${movingDestination.endTime}`,
        };
        const randomSlots = getOpenSlotSuggestions(
          blockerCandidate,
          [...unaffectedEntries, projectedMovingEntry],
          blockerAvailabilityRows,
            { limit: 500, preventParallel, allowConflictPlacement: true }
        );
        if (randomSlots.length === 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: 'Nie znaleziono wolnego terminu w zgłoszonej dostępności blokującego prowadzącego.',
          });
        }
        const selectedSlot = randomSlots[randomInt(randomSlots.length)];
        destinations[1] = {
          ...destinations[1],
          day: selectedSlot.day,
          startTime: selectedSlot.startTime,
          endTime: selectedSlot.endTime,
        };
      }
      const projectedEntries = destinations.map(({ entry, day, startTime, endTime }) => ({
        ...entry,
        planId,
        planEntryId: entry.id_plan_zajec,
        day,
        time: `${startTime} - ${endTime}`,
      }));

      for (const destination of destinations) {
        const { entry, day, startTime, endTime } = destination;
        const sourceStartTime = String(entry.start_time).slice(0, 5);
        const validation = await inspectMoveResolution(
          {
            ...entry,
            planId,
            planEntryId: entry.id_plan_zajec,
            day: entry.day_of_week,
            time: `${sourceStartTime} - ${String(entry.end_time).slice(0, 5)}`,
            sourceDay: entry.day_of_week,
            sourceStartTime,
          },
          [
            ...unaffectedEntries,
            ...projectedEntries.filter((candidate) => (
              Number(candidate.planEntryId) !== Number(entry.id_plan_zajec)
            )),
          ],
          await getLecturerAvailabilityRows(client, entry.lecturerId),
          { day, startTime, endTime },
          { preventParallel, allowConflictPlacement: true }
        );
        if (!validation.allowed) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: validation.reason || 'Wybrane terminy zajęć nie są już dostępne.',
          });
        }
      }
    }

    destinations.forEach(({ entry, day, startTime, endTime }, index) => {
      reportEntries.forEach((reportEntry) => {
        if (!matchesReportEntry(reportEntry, entry, requestedEntries[index])) return;
        reportEntry.planEntryId = entry.id_plan_zajec;
        reportEntry.day = day;
        reportEntry.time = `${startTime} - ${endTime}`;
        delete reportEntry.manualOrderKey;
        delete reportEntry.manualOrder;
      });
    });
    for (const { entry, day, startTime, endTime } of destinations) {
      await client.query(
        `UPDATE plan_zajec
         SET day_of_week = $3, start_time = $4::time, end_time = $5::time
         WHERE id_plan_zajec = $1 AND plan_id = $2`,
        [entry.id_plan_zajec, planId, day, startTime, endTime]
      );
    }

    const reportMetadata = reportContent.metadata || {};
    if (!reportMetadata.manual) {
      Object.values(reportContent.results || {}).forEach((variant) => {
        if (variant?.stats) {
          variant.stats = calculateGeneratedPlanSoftStats(variant.stats, variant.plan || []);
        }
      });
    }
    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );

    const synchronizedPlans = new Set();
    for (const { entry, day, startTime, endTime } of destinations) {
      const isCommonCourse = getSharedPlanSpecializations(
        entry.semester,
        entry.specialization,
        entry.type
      ).length > 0;
      if (!isCommonCourse) continue;
      const reportEntry = reportEntryById.get(Number(entry.id_plan_zajec));
      const synchronized = await synchronizeSharedLecture(client, {
        sourcePlanId: planId,
        sourceEntry: {
          ...reportEntry,
          courseId: entry.courseId,
          day,
          time: `${startTime} - ${endTime}`,
          roomId: entry.roomId,
        },
        semester: String(reportMetadata.semester || ''),
        studyMode: normalizePlanStudyMode(reportMetadata.studyMode),
        sourceSpecialization: reportMetadata.specialization,
      });
      synchronized.forEach((id) => synchronizedPlans.add(id));
    }

    await client.query('COMMIT');
    return res.json({
      message: requestedDestinations
        ? 'Terminy zajęć zostały zaktualizowane razem'
        : 'Terminy zajęć zostały zamienione',
      entries: destinations.map(({ entry, day, startTime, endTime }) => ({
        planEntryId: entry.id_plan_zajec,
        courseId: entry.courseId,
        day,
        time: `${startTime} - ${endTime}`,
      })),
      synchronized: synchronizedPlans.size > 0,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zamiany terminów zajęć w planie:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zamiany terminów zajęć' });
  } finally {
    client.release();
  }
});

router.put('/:id/swap-between-plans', async (req, res) => {
  const sourcePlanId = toSafeInteger(req.params.id);
  const targetPlanId = toSafeInteger(req.body?.otherPlanId);
  const sourceEntryId = toSafeInteger(req.body?.sourcePlanEntryId);
  const targetEntryId = toSafeInteger(req.body?.targetPlanEntryId);
  const sourcePlanKey = typeof req.body?.sourcePlanKey === 'string' ? req.body.sourcePlanKey : '';
  const targetPlanKey = typeof req.body?.targetPlanKey === 'string' ? req.body.targetPlanKey : '';
  const sourceDay = req.body?.sourceDay;
  const sourceStartTime = req.body?.sourceStartTime;
  const targetDay = req.body?.targetDay;
  const targetStartTime = req.body?.targetStartTime;
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  const isValidPlacement = (day, startTime) => (
    allowedDays.includes(day)
    && typeof startTime === 'string'
    && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime)
  );
  const hasSourcePlacement = sourceDay != null || sourceStartTime != null;
  const hasTargetPlacement = targetDay != null || targetStartTime != null;

  if (sourcePlanId == null || targetPlanId == null || sourcePlanId === targetPlanId
    || sourceEntryId == null || sourceEntryId <= 0
    || targetEntryId == null || targetEntryId <= 0 || sourceEntryId === targetEntryId
    || !sourcePlanKey || !targetPlanKey
    || (hasSourcePlacement && !isValidPlacement(sourceDay, sourceStartTime))
    || (hasTargetPlacement && !isValidPlacement(targetDay, targetStartTime))) {
    return res.status(400).json({ error: 'Nieprawidłowe dane zamiany zajęć między planami' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entriesResult = await client.query(
      `SELECT pz.id_plan_zajec, pz.plan_id, pz.day_of_week, pz.start_time, pz.end_time,
              pz.sala_id AS "roomId", pz.zajecia_id AS "courseId",
              pr.semestr AS semester, pr.tryb AS "studyMode",
              pr.specjalnosc AS specialization, z.typ AS type,
              COALESCE(z.wykladowca_id, pr.wykladowca_id) AS "lecturerId",
              z.grupa AS "groupId", z.data_rozpoczecia, z.data_zakonczenia,
              z.tydzien_od, z.tydzien_do, z.cykl_tygodniowy,
              (SELECT array_agg(DISTINCT gd.nazwa)
               FROM zajecia_grupy zg
               JOIN grupy_dziekanskie gd ON gd.id_grupy = zg.grupa_id
               WHERE zg.zajecia_id = z.idzajecia) AS groups
       FROM plan_zajec pz
       JOIN zajecia z ON z.idzajecia = pz.zajecia_id
       JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
       WHERE pz.id_plan_zajec = ANY($1::int[])
       ORDER BY pz.id_plan_zajec
       FOR UPDATE OF pz`,
      [[sourceEntryId, targetEntryId]]
    );
    const sourceEntry = entriesResult.rows.find((entry) => (
      Number(entry.id_plan_zajec) === sourceEntryId
      && Number(entry.plan_id) === sourcePlanId
    ));
    const targetEntry = entriesResult.rows.find((entry) => (
      Number(entry.id_plan_zajec) === targetEntryId
      && Number(entry.plan_id) === targetPlanId
    ));
    if (entriesResult.rows.length !== 2 || !sourceEntry || !targetEntry) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie znaleziono obu zajęć w wybranych planach' });
    }
    const reportResult = await client.query(
      `SELECT plan_id_fk, zawartosc
       FROM raport
       WHERE plan_id_fk = ANY($1::int[])
       ORDER BY plan_id_fk
       FOR UPDATE`,
      [[sourcePlanId, targetPlanId]]
    );
    const reports = new Map(reportResult.rows.map((row) => [
      Number(row.plan_id_fk),
      parseReportContent(row.zawartosc),
    ]));
    const sourceReport = reports.get(sourcePlanId);
    const targetReport = reports.get(targetPlanId);
    const sourceVariant = sourceReport?.results?.[sourcePlanKey];
    const targetVariant = targetReport?.results?.[targetPlanKey];
    const resolveReportEntry = (variant, scheduleEntry, planEntryId) => {
      const entries = Array.isArray(variant?.plan) ? variant.plan : [];
      const idMatches = entries.filter((entry) => (
        toSafeInteger(entry.planEntryId) === planEntryId
      ));
      if (idMatches.length === 1) return idMatches[0];
      if (idMatches.length > 1) return null;

      const courseEntries = entries.filter((entry) => (
        getPlanEntryZajeciaId(entry) === Number(scheduleEntry.courseId)
      ));
      const startTime = String(scheduleEntry.start_time).slice(0, 5);
      const exactMatches = courseEntries.filter((entry) => (
        normalizePlanDay(entry.day) === normalizePlanDay(scheduleEntry.day_of_week)
        && String(entry.startTime || entry.time || '')
          .split('-')[0].trim().slice(0, 5) === startTime
      ));
      const matchedEntry = exactMatches.length === 1
        ? exactMatches[0]
        : courseEntries.length === 1 ? courseEntries[0] : null;
      if (matchedEntry) matchedEntry.planEntryId = planEntryId;
      return matchedEntry;
    };
    const sourceReportEntry = resolveReportEntry(sourceVariant, sourceEntry, sourceEntryId);
    const targetReportEntry = resolveReportEntry(targetVariant, targetEntry, targetEntryId);
    if (!sourceVariant || !targetVariant || !sourceReportEntry || !targetReportEntry) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie znaleziono zajęć w wybranych wariantach raportów' });
    }

    const toMinutes = (value) => {
      const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
      return hours * 60 + minutes;
    };
    const formatTime = (minutes) => (
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
    );
    const sourceDuration = toMinutes(sourceEntry.end_time) - toMinutes(sourceEntry.start_time);
    const targetDuration = toMinutes(targetEntry.end_time) - toMinutes(targetEntry.start_time);
    if (![sourceDuration, targetDuration].every((duration) => Number.isFinite(duration) && duration > 0)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie można zamienić zajęć z nieprawidłowym czasem trwania' });
    }

    const destinations = [
      {
        entry: sourceEntry,
        report: sourceReport,
        variant: sourceVariant,
        planId: sourcePlanId,
        planKey: sourcePlanKey,
        reportEntry: sourceReportEntry,
        day: sourceDay ?? targetEntry.day_of_week,
        start: toMinutes(sourceStartTime ?? targetEntry.start_time),
        duration: sourceDuration,
      },
      {
        entry: targetEntry,
        report: targetReport,
        variant: targetVariant,
        planId: targetPlanId,
        planKey: targetPlanKey,
        reportEntry: targetReportEntry,
        day: targetDay ?? sourceEntry.day_of_week,
        start: toMinutes(targetStartTime ?? sourceEntry.start_time),
        duration: targetDuration,
      },
    ].map((destination) => ({
      ...destination,
      startTime: formatTime(destination.start),
      endTime: formatTime(destination.start + destination.duration),
    }));
    const getDestinationConflictContext = (destination, conflict = {}) => (
      formatScheduleConflictContext({
        semesters: conflict.semesters,
        semester: conflict.semester,
        specialization: conflict.specialization || conflict.specjalnosc,
      }, {
        semester: destination.reportEntry.semester
          || destination.entry.semester
          || destination.report.metadata?.semester
          || destination.planKey.split('|')[0],
        specialization: destination.reportEntry.specialization
          || destination.reportEntry.specjalnosc
          || destination.entry.specialization
          || destination.report.metadata?.specialization
          || getPlanVariantSpecialization(destination.planKey),
      })
    );
    if (destinations.some(({ start, duration }) => start < 0 || start + duration > 24 * 60)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Zamiana wykracza poza zakres doby' });
    }

    for (const destination of destinations) {
      const candidate = {
        ...destination.reportEntry,
        ...destination.entry,
        planId: destination.planId,
        planEntryId: destination.entry.id_plan_zajec,
        day: destination.day,
        time: `${destination.startTime} - ${destination.endTime}`,
        semester: destination.reportEntry.semester ?? destination.report.metadata?.semester,
      };
      const otherEntries = destination.variant.plan
        .filter((entry) => toSafeInteger(entry.planEntryId) !== Number(destination.entry.id_plan_zajec))
        .map((entry) => ({
          ...entry,
          planId: destination.planId,
          semester: entry.semester ?? destination.report.metadata?.semester,
        }));
      const conflicts = findScheduleConflictsInEntries(candidate, otherEntries);
      if (conflicts.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: `Zamiana powoduje kolizję w ${getDestinationConflictContext(destination, conflicts[0])} (${conflicts[0].resources.join(', ')})`,
        });
      }
    }

    const activePlanResult = await client.query(
      `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
       FROM plan p JOIN raport r ON r.plan_id_fk = p.id_plan
       ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
    );
    const activeSelections = getCurrentPlanSelections(activePlanResult.rows);
    const activePlanIds = [
      sourcePlanId,
      targetPlanId,
      ...activeSelections.map((selection) => Number(selection.planId)),
    ];
    const databaseEntries = await getCurrentPlanScheduleEntries(client, activePlanIds);
    const projectedScheduleEntries = mergePlanScheduleEntries(
      ...activeSelections
        .filter((selection) => (
          String(selection.planId) !== String(sourcePlanId)
          && String(selection.planId) !== String(targetPlanId)
        ))
        .flatMap((selection) => (
          selection.report.results?.[selection.planKey]?.plan || []
        ).map((entry) => ({
          ...entry,
          planId: selection.planId,
          semester: entry.semester ?? selection.semester,
          studyMode: entry.studyMode ?? selection.studyMode,
        }))),
      ...(sourceVariant.plan || []).map((entry) => ({ ...entry, planId: sourcePlanId })),
      ...(targetVariant.plan || []).map((entry) => ({ ...entry, planId: targetPlanId })),
      databaseEntries
    ).filter((entry) => !destinations.some((destination) => (
      String(entry.planId) === String(destination.planId)
      && Number(entry.planEntryId) === Number(destination.entry.id_plan_zajec)
    )));
    for (const destination of destinations) {
      const availabilityRows = await getLecturerAvailabilityRows(
        client,
        destination.entry.lecturerId
      );
      const candidate = {
        ...destination.reportEntry,
        ...destination.entry,
        planId: destination.planId,
        planEntryId: destination.entry.id_plan_zajec,
        sourceDay: destination.entry.day_of_week,
        sourceStartTime: String(destination.entry.start_time).slice(0, 5),
        semester: destination.reportEntry.semester ?? destination.entry.semester,
        studyMode: destination.reportEntry.studyMode ?? destination.entry.studyMode,
        specialization: destination.reportEntry.specialization ?? destination.entry.specialization,
      };
      const validation = inspectMoveResolution(candidate, projectedScheduleEntries, availabilityRows, {
        day: destination.day,
        startTime: destination.startTime,
        endTime: destination.endTime,
      }, {
        ignoreLecturerAvailability: true,
      });
      if (!validation.allowed) {
        await client.query('ROLLBACK');
        const conflict = validation.conflicts?.[0];
        const resources = conflict?.resources?.length > 0
          ? ` Konflikt zasobu: ${conflict.resources.join(', ')}.`
          : '';
        return res.status(409).json({
          error: `${validation.reason || 'Zamiana powoduje konflikt z innym planem lub dostępnością prowadzącego.'} (${getDestinationConflictContext(destination, conflict)})${resources}`,
        });
      }
      projectedScheduleEntries.push({
        ...candidate,
        day: destination.day,
        time: `${destination.startTime} - ${destination.endTime}`,
      });
    }

    const updateReportEntry = (report, planEntryId, day, startTime, endTime) => {
      let updated = false;
      Object.values(report.results || {}).forEach((variant) => {
        if (!Array.isArray(variant?.plan)) return;
        variant.plan.forEach((entry) => {
          if (toSafeInteger(entry.planEntryId) !== planEntryId) return;
          entry.day = day;
          entry.time = `${startTime} - ${endTime}`;
          delete entry.manualOrderKey;
          delete entry.manualOrder;
          updated = true;
        });
      });
      if (!report.metadata?.manual) {
        Object.values(report.results || {}).forEach((variant) => {
          if (variant?.stats) {
            variant.stats = calculateGeneratedPlanSoftStats(variant.stats, variant.plan || []);
          }
        });
      }
      return updated;
    };
    for (const destination of destinations) {
      const updated = updateReportEntry(
        destination.report,
        Number(destination.entry.id_plan_zajec),
        destination.day,
        destination.startTime,
        destination.endTime
      );
      if (!updated) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Nie udało się zaktualizować raportu obu planów' });
      }
    }

    for (const destination of destinations) {
      await client.query(
        `UPDATE plan_zajec
         SET day_of_week = $3, start_time = $4::time, end_time = $5::time
         WHERE id_plan_zajec = $1 AND plan_id = $2`,
        [
          destination.entry.id_plan_zajec,
          destination.planId,
          destination.day,
          destination.startTime,
          destination.endTime,
        ]
      );
      await client.query(
        'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
        [destination.planId, JSON.stringify(destination.report)]
      );
    }

    const synchronizedPlans = new Set();
    for (const destination of destinations) {
      if (getSharedPlanSpecializations(
        destination.entry.semester,
        destination.entry.specialization,
        destination.entry.type
      ).length === 0) continue;
      const synchronized = await synchronizeSharedLecture(client, {
        sourcePlanId: destination.planId,
        sourceEntry: {
          ...destination.reportEntry,
          courseId: destination.entry.courseId,
          day: destination.day,
          time: `${destination.startTime} - ${destination.endTime}`,
          roomId: destination.entry.roomId,
        },
        semester: String(destination.report.metadata?.semester || ''),
        studyMode: normalizePlanStudyMode(destination.report.metadata?.studyMode),
        sourceSpecialization: destination.report.metadata?.specialization,
      });
      synchronized.forEach((id) => synchronizedPlans.add(id));
    }

    await client.query('COMMIT');
    return res.json({
      message: 'Zajęcia zostały zamienione między planami',
      entries: destinations.map((destination) => ({
        planId: destination.planId,
        planEntryId: destination.entry.id_plan_zajec,
        day: destination.day,
        time: `${destination.startTime} - ${destination.endTime}`,
      })),
      synchronized: synchronizedPlans.size > 0,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd zamiany zajęć między planami:', error);
    return res.status(500).json({ error: 'Błąd serwera podczas zamiany zajęć między planami' });
  } finally {
    client.release();
  }
});

router.post('/:id/copy', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const courseId = getPlanEntryZajeciaId({ courseId: req.body?.courseId });
  const sourcePlanEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const { day, startTime, previousDay, previousStartTime, planKey } = req.body || {};
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  const timePattern = /^\d{2}:\d{2}$/;
  const timeMatch = typeof startTime === 'string' ? startTime.match(timePattern) : null;

  if (planId == null || courseId == null || (req.body?.planEntryId != null && sourcePlanEntryId == null)
    || !allowedDays.includes(day) || !timeMatch || !timePattern.test(previousStartTime || '')
    || typeof previousDay !== 'string') {
    return res.status(400).json({ error: 'Nieprawidłowe dane kopiowanych zajęć' });
  }

  const startMinutes = Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3, 5));
  if (Number(startTime.slice(0, 2)) > 23 || Number(startTime.slice(3, 5)) > 59) {
    return res.status(400).json({ error: 'Nieprawidłowa godzina rozpoczęcia' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    const reportContent = reportResult.rows[0]?.zawartosc
      ? parseReportContent(reportResult.rows[0].zawartosc)
      : null;
    if (!reportContent) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const normalizeDay = (value) => String(value || '')
      .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
      .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
    const variants = Object.entries(reportContent.results || {})
      .filter(([key]) => !planKey || key === planKey);
    let sourceVariant = null;
    let sourceReportEntry = null;
    for (const [, variant] of variants) {
      if (!Array.isArray(variant?.plan)) continue;
      const match = variant.plan.find((entry) =>
        (sourcePlanEntryId != null && Number(entry.planEntryId) === sourcePlanEntryId)
        || (String(entry.courseId) === String(req.body.courseId)
          && normalizeDay(entry.day) === normalizeDay(previousDay)
          && String(entry.time || '').startsWith(previousStartTime))
      );
      if (match) {
        sourceVariant = variant;
        sourceReportEntry = match;
        break;
      }
    }
    if (!sourceReportEntry) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono kopiowanych zajęć w raporcie planu' });
    }

    const sourceRowsResult = await client.query(
      `SELECT id_plan_zajec, sala_id, day_of_week, start_time, end_time
       FROM plan_zajec
       WHERE plan_id = $1 AND zajecia_id = $2
       FOR UPDATE`,
      [planId, courseId]
    );
    const sourceRows = sourceRowsResult.rows.filter((row) =>
      (sourcePlanEntryId == null || Number(row.id_plan_zajec) === sourcePlanEntryId)
      && normalizeDay(row.day_of_week) === normalizeDay(previousDay)
      && String(row.start_time).slice(0, 5) === previousStartTime
    );
    if (sourceRows.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie można jednoznacznie wskazać kopiowanych zajęć' });
    }

    const toMinutes = (value) => {
      const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
      return hours * 60 + minutes;
    };
    const duration = toMinutes(sourceRows[0].end_time) - toMinutes(sourceRows[0].start_time);
    if (!Number.isFinite(duration) || duration <= 0 || startMinutes + duration > 24 * 60) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Kopiowanie wykracza poza zakres doby' });
    }
    const formatTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const newStart = formatTime(startMinutes);
    const newEnd = formatTime(startMinutes + duration);
    const insertedResult = await client.query(
      `INSERT INTO plan_zajec (plan_id, sala_id, zajecia_id, day_of_week, start_time, end_time)
       SELECT plan_id, sala_id, zajecia_id, $3, $4::time, $5::time
       FROM plan_zajec WHERE id_plan_zajec = $1 AND plan_id = $2
       RETURNING id_plan_zajec`,
      [sourceRows[0].id_plan_zajec, planId, day, newStart, newEnd]
    );
    if (insertedResult.rows.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie udało się utworzyć kopii zajęć' });
    }

    const copiedEntry = {
      ...sourceReportEntry,
      planEntryId: insertedResult.rows[0].id_plan_zajec,
      day,
      time: `${newStart} - ${newEnd}`,
      isPlanCopy: true,
    };
    sourceVariant.plan.push(copiedEntry);
    if (!reportContent.metadata?.manual && sourceVariant.stats) {
      sourceVariant.stats = calculateGeneratedPlanSoftStats(sourceVariant.stats, sourceVariant.plan);
    }
    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({ message: 'Zajęcia zostały skopiowane', entry: copiedEntry });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd kopiowania zajęć w planie:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas kopiowania zajęć' });
  } finally {
    client.release();
  }
});

router.delete('/:id/copy/:entryId', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const entryId = toSafeInteger(req.params.entryId);
  if (planId == null || entryId == null) {
    return res.status(400).json({ error: 'Nieprawidłowy plan lub wpis kopiowanych zajęć' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    const matchingVariants = Object.values(reportContent.results || {}).filter((variant) => (
      Array.isArray(variant?.plan)
      && variant.plan.some((entry) => Number(entry.planEntryId) === entryId && entry.isPlanCopy === true)
    ));
    if (matchingVariants.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono kopii zajęć do usunięcia' });
    }

    const deleteResult = await client.query(
      'DELETE FROM plan_zajec WHERE plan_id = $1 AND id_plan_zajec = $2',
      [planId, entryId]
    );
    if (deleteResult.rowCount !== 1) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono kopii zajęć w planie' });
    }

    matchingVariants.forEach((variant) => {
      variant.plan = variant.plan.filter((entry) => Number(entry.planEntryId) !== entryId);
      if (!reportContent.metadata?.manual && variant.stats) {
        variant.stats = calculateGeneratedPlanSoftStats(variant.stats, variant.plan);
      }
    });
    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({ message: 'Cofnięto kopiowanie zajęć' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd cofania kopiowania zajęć:', error);
    return res.status(500).json({ error: 'Nie udało się cofnąć kopiowania zajęć' });
  } finally {
    client.release();
  }
});

router.put('/:id/reorder', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey : '';
  const orderKey = typeof req.body?.orderKey === 'string' ? req.body.orderKey : '';
  const orderedIds = Array.isArray(req.body?.planEntryIds) ? req.body.planEntryIds.map(toSafeInteger) : [];
  const orderKeyMatch = orderKey.match(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\|([01]\d|2[0-3]):[0-5]\d$/);

  if (planId == null || !planKey || !orderKeyMatch || orderedIds.length < 2
    || orderedIds.some((id) => id == null || id <= 0)
    || new Set(orderedIds).size !== orderedIds.length) {
    return res.status(400).json({ error: 'Nieprawidłowe dane zmiany kolejności bloczków' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!result.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const report = parseReportContent(result.rows[0].zawartosc);
    const variant = report.results?.[planKey];
    if (!report.metadata?.manual || !Array.isArray(variant?.plan)) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono ręcznego wariantu planu' });
    }

    const dayNames = {
      monday: 'poniedzialek',
      tuesday: 'wtorek',
      wednesday: 'sroda',
      thursday: 'czwartek',
      friday: 'piatek',
      saturday: 'sobota',
      sunday: 'niedziela',
    };
    const normalizeDay = (value) => String(value || '')
      .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
      .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
    const orderedEntries = orderedIds.map((id) => variant.plan.find((entry) => Number(entry.planEntryId) === id));
    if (orderedEntries.some((entry) => !entry)
      || orderedEntries.some((entry) => normalizeDay(entry.day) !== dayNames[orderKeyMatch[1]])) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie można wskazać bloczków z tej grupy' });
    }

    orderedEntries.forEach((entry, index) => {
      entry.manualOrderKey = orderKey;
      entry.manualOrder = index;
    });
    await saveManualPlanReport(client, planId, report);
    await client.query('COMMIT');
    return res.json({ message: 'Zapisano nową kolejność bloczków' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zmiany kolejności bloczków planu:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zmiany kolejności bloczków' });
  } finally {
    client.release();
  }
});

router.put('/:id/group', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const reportCourseId = req.body?.courseId;
  const group = typeof req.body?.group === 'string' ? req.body.group.trim() : null;
  const { day, startTime, planKey } = req.body || {};
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  const courseId = getPlanEntryZajeciaId({ courseId: reportCourseId });

  if (planId == null || group == null || group.length > 100
    || (req.body?.planEntryId != null && planEntryId == null)
    || (planEntryId == null && (courseId == null || !allowedDays.includes(day) || !/^\d{2}:\d{2}$/.test(startTime || '')))) {
    return res.status(400).json({ error: 'Nieprawidłowe dane zmiany numeru grupy' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const normalizeDay = (value) => String(value || '')
      .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
      .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    const variants = Object.entries(reportContent.results || {})
      .filter(([key]) => !planKey || key === planKey);
    const matchingEntries = [];
    variants.forEach(([, variant]) => {
      if (!Array.isArray(variant?.plan)) return;
      variant.plan.forEach((entry) => {
        const matches = planEntryId != null
          ? Number(entry.planEntryId) === planEntryId
          : entry.planEntryId == null
            && String(entry.courseId) === String(reportCourseId)
            && normalizeDay(entry.day) === normalizeDay(day)
            && String(entry.time || '').startsWith(startTime);
        if (matches) matchingEntries.push(entry);
      });
    });
    if (matchingEntries.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }

    matchingEntries.forEach((entry) => {
      entry.group = group;
      if (Object.prototype.hasOwnProperty.call(entry, 'grupa')) entry.grupa = group;
    });
    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({ message: 'Numer grupy został zmieniony', group });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zmiany numeru grupy zajęć:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zmiany numeru grupy' });
  } finally {
    client.release();
  }
});

router.put('/:id/type', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const courseId = req.body?.courseId;
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey : null;
  const type = typeof req.body?.type === 'string' ? req.body.type.trim() : '';
  const allowedTypes = ['Wykład', 'Ćwiczenia', 'Laboratorium', 'Projekt', 'Seminarium', 'Wykład/Laboratorium', 'Inne'];

  if (planId == null || courseId == null
    || (req.body?.planEntryId != null && planEntryId == null)
    || !allowedTypes.includes(type)) {
    return res.status(400).json({ error: 'Nieprawidłowe dane typu zajęć' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    let typeUpdated = false;
    Object.entries(reportContent.results || {}).forEach(([key, variant]) => {
      if (planKey && key !== planKey) return;
      if (!Array.isArray(variant?.plan)) return;
      variant.plan.forEach((entry) => {
        if (planEntryId != null
          ? Number(entry.planEntryId) !== planEntryId
          : String(entry.courseId) !== String(courseId)) return;
        entry.type = type;
        typeUpdated = true;
      });
    });

    if (!typeUpdated) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }

    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({ message: 'Typ zajęć został zapisany', type });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zapisu typu zajęć:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zapisu typu zajęć' });
  } finally {
    client.release();
  }
});

router.put('/:id/lecturer', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const courseId = getPlanEntryZajeciaId({ courseId: req.body?.courseId });
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const hasLecturerId = req.body?.lecturerId != null && req.body.lecturerId !== '';
  const lecturerId = hasLecturerId ? toSafeInteger(req.body.lecturerId) : null;
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey : null;
  const { day, startTime } = req.body || {};
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];

  if (planId == null || (hasLecturerId && (lecturerId == null || lecturerId < 1))
    || (req.body?.planEntryId != null && planEntryId == null)
    || (planEntryId == null && (courseId == null || !allowedDays.includes(day) || !/^\d{2}:\d{2}$/.test(startTime || '')))) {
    return res.status(400).json({ error: 'Nieprawidłowe dane zmiany prowadzącego' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lecturerResult = lecturerId == null
      ? { rows: [{ id: null, imie: '', nazwisko: '', tytul_naukowy: '' }] }
      : await client.query(
        `SELECT idwykladowca AS id, imie, nazwisko, tytul_naukowy
         FROM wykladowca
         WHERE idwykladowca = $1`,
        [lecturerId]
      );
    if (lecturerId != null && lecturerResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono wybranego prowadzącego' });
    }

    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const normalizeDay = (value) => String(value || '')
      .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
      .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    const reportVariants = Object.entries(reportContent.results || {})
      .filter(([key]) => !planKey || key === planKey)
      .flatMap(([, variant]) => Array.isArray(variant?.plan) ? variant.plan : []);
    let matchingEntries = planEntryId == null
      ? []
      : reportVariants.filter((entry) => Number(entry.planEntryId) === planEntryId);

    if (matchingEntries.length === 0 && courseId != null && day && startTime) {
      matchingEntries = reportVariants.filter((entry) =>
        getPlanEntryZajeciaId(entry) === courseId
        && normalizeDay(entry.day) === normalizeDay(day)
        && String(entry.time || '').split('-')[0].trim() === startTime
      );
    }

    if (matchingEntries.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }

    const lecturer = lecturerResult.rows[0];
    const lecturerName = lecturerId == null
      ? ''
      : [lecturer.tytul_naukowy, lecturer.imie, lecturer.nazwisko]
        .filter((part) => String(part || '').trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim() || `Wykładowca ${lecturer.id}`;
    matchingEntries.forEach((entry) => {
      entry.lecturerId = lecturerId;
      entry.lecturer = lecturerName;
      if (Object.prototype.hasOwnProperty.call(entry, 'wykladowca_id')) entry.wykladowca_id = lecturerId;
      if (Object.prototype.hasOwnProperty.call(entry, 'lecturer_id')) entry.lecturer_id = lecturerId;
      if (Object.prototype.hasOwnProperty.call(entry, 'idwykladowca')) entry.idwykladowca = lecturerId;
    });

    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({
      message: 'Prowadzący został zmieniony',
      lecturerId,
      lecturer: lecturerName,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zmiany prowadzącego zajęć:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zmiany prowadzącego' });
  } finally {
    client.release();
  }
});

router.put('/:id/details', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const courseId = getPlanEntryZajeciaId({ courseId: req.body?.courseId });
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey : null;
  const changes = req.body?.changes;
  const allowedTypes = ['Wykład', 'Ćwiczenia', 'Laboratorium', 'Projekt', 'Seminarium', 'Wykład/Laboratorium', 'Inne'];
  const allowedFields = new Set(['comment', 'type', 'lecturerId', 'group', 'roomId']);
  const changeFields = changes && typeof changes === 'object' && !Array.isArray(changes)
    ? Object.keys(changes)
    : [];
  const hasLecturerId = Object.prototype.hasOwnProperty.call(changes || {}, 'lecturerId');
  const lecturerId = !hasLecturerId || changes.lecturerId == null || changes.lecturerId === ''
    ? null
    : toSafeInteger(changes.lecturerId);
  const hasRoomId = Object.prototype.hasOwnProperty.call(changes || {}, 'roomId');
  const roomId = !hasRoomId || changes.roomId == null || changes.roomId === ''
    ? null
    : toSafeInteger(changes.roomId);
  const comment = typeof changes?.comment === 'string' ? changes.comment.trim() : null;
  const type = typeof changes?.type === 'string' ? changes.type.trim() : '';
  const group = typeof changes?.group === 'string' ? changes.group.trim() : null;

  if (planId == null || courseId == null
    || (req.body?.planEntryId != null && planEntryId == null)
    || changeFields.length === 0 || changeFields.some((field) => !allowedFields.has(field))
    || (Object.prototype.hasOwnProperty.call(changes, 'comment') && (comment == null || comment.length > 500))
    || (Object.prototype.hasOwnProperty.call(changes, 'type') && !allowedTypes.includes(type))
    || (Object.prototype.hasOwnProperty.call(changes, 'lecturerId') && changes.lecturerId != null
      && changes.lecturerId !== '' && (lecturerId == null || lecturerId < 1))
    || (hasRoomId && changes.roomId != null && changes.roomId !== ''
      && (roomId == null || roomId < 1))
    || (Object.prototype.hasOwnProperty.call(changes, 'group') && (group == null || group.length > 100))) {
    return res.status(400).json({ error: 'Nieprawidłowe dane edycji zajęć' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    const matchingVariants = Object.entries(reportContent.results || {})
      .filter(([key]) => !planKey || key === planKey)
      .filter(([, variant]) => Array.isArray(variant?.plan));
    let matchingEntries = planEntryId == null
      ? []
      : matchingVariants.flatMap(([, variant]) => variant.plan)
        .filter((entry) => Number(entry.planEntryId) === planEntryId);

    if (matchingEntries.length === 0 && courseId != null && req.body?.day && req.body?.startTime) {
      matchingEntries = matchingVariants.flatMap(([, variant]) => variant.plan)
        .filter((entry) => getPlanEntryZajeciaId(entry) === courseId
          && normalizePlanDay(entry.day) === normalizePlanDay(req.body.day)
          && String(entry.time || '').split('-')[0].trim() === req.body.startTime);
    }

    if (matchingEntries.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }

    let lecturer = null;
    if (hasLecturerId && lecturerId != null) {
      const lecturerResult = await client.query(
        `SELECT idwykladowca AS id, imie, nazwisko, tytul_naukowy
         FROM wykladowca
         WHERE idwykladowca = $1`,
        [lecturerId]
      );
      if (lecturerResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Nie znaleziono wybranego prowadzącego' });
      }
      lecturer = lecturerResult.rows[0];
    }

    const lecturerName = lecturer
      ? [lecturer.tytul_naukowy, lecturer.imie, lecturer.nazwisko]
        .filter((part) => String(part || '').trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim() || `Wykładowca ${lecturer.id}`
      : '';

    let room = null;
    if (hasRoomId && roomId != null) {
      const roomResult = await client.query(
        'SELECT id_sala AS id, nazwa, budynek FROM sala WHERE id_sala = $1',
        [roomId]
      );
      if (roomResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Nie znaleziono wybranej sali' });
      }
      room = roomResult.rows[0];
    }
    const roomLabel = room
      ? (String(room.nazwa || '').trim() || `Sala ${room.id}`)
      : null;

    matchingEntries.forEach((entry) => {
      if (Object.prototype.hasOwnProperty.call(changes, 'comment')) entry.comment = comment;
      if (Object.prototype.hasOwnProperty.call(changes, 'type')) entry.type = type;
      if (Object.prototype.hasOwnProperty.call(changes, 'group')) {
        entry.group = group;
        if (Object.prototype.hasOwnProperty.call(entry, 'grupa')) entry.grupa = group;
      }
      if (hasRoomId) {
        entry.room = roomLabel;
        entry.roomId = roomId;
        if (Object.prototype.hasOwnProperty.call(entry, 'sala_id')) entry.sala_id = roomId;
        if (Object.prototype.hasOwnProperty.call(entry, 'sala')) entry.sala = roomLabel;
      }
      if (hasLecturerId) {
        entry.lecturerId = lecturerId;
        entry.lecturer = lecturerName;
        if (Object.prototype.hasOwnProperty.call(entry, 'wykladowca_id')) entry.wykladowca_id = lecturerId;
        if (Object.prototype.hasOwnProperty.call(entry, 'lecturer_id')) entry.lecturer_id = lecturerId;
        if (Object.prototype.hasOwnProperty.call(entry, 'idwykladowca')) entry.idwykladowca = lecturerId;
      }
    });

    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    if (hasRoomId) {
      const matchedPlanEntryIds = matchingEntries
        .map((entry) => toSafeInteger(entry.planEntryId))
        .filter((id) => id != null);
      if (matchedPlanEntryIds.length > 0) {
        await client.query(
          `UPDATE plan_zajec
           SET sala_id = $2
           WHERE plan_id = $1 AND id_plan_zajec = ANY($3::int[])`,
          [planId, roomId, matchedPlanEntryIds]
        );
      } else {
        // Raporty wygenerowane przez solver nie zawierają id_plan_zajec,
        // dlatego dopasowuję wpisy po przedmiocie, dniu i godzinie rozpoczęcia.
        for (const entry of matchingEntries) {
          const entryCourseId = getPlanEntryZajeciaId(entry);
          const entryDay = normalizePlanDay(entry.day);
          const entryStartTime = String(entry.time || '').split('-')[0].trim();
          if (entryCourseId == null || !entryDay || !entryStartTime) continue;
          await client.query(
            `UPDATE plan_zajec
             SET sala_id = $3
             WHERE plan_id = $1 AND zajecia_id = $2
               AND LOWER(day_of_week) = $4 AND start_time = $5::time`,
            [planId, entryCourseId, roomId, entryDay, entryStartTime]
          );
        }
      }
    }
    await client.query('COMMIT');
    return res.json({
      message: 'Zmiany zajęć zostały zapisane',
      comment,
      type,
      group,
      lecturerId,
      lecturer: lecturerName,
      roomId,
      room: roomLabel,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zapisu szczegółów zajęć:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zapisu szczegółów zajęć' });
  } finally {
    client.release();
  }
});

router.put('/:id/comment', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const courseId = req.body?.courseId;
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : null;

  if (planId == null || courseId == null || (req.body?.planEntryId != null && planEntryId == null) || comment == null || comment.length > 500) {
    return res.status(400).json({ error: 'Nieprawidłowe dane komentarza' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (reportResult.rows.length === 0 || !reportResult.rows[0].zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
    }

    const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
    let commentUpdated = false;
    Object.values(reportContent.results || {}).forEach((variant) => {
      if (!Array.isArray(variant?.plan)) return;
      variant.plan.forEach((entry) => {
        if (planEntryId != null ? Number(entry.planEntryId) !== planEntryId : String(entry.courseId) !== String(courseId)) return;
        entry.comment = comment;
        commentUpdated = true;
      });
    });

    if (!commentUpdated) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }

    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({ message: 'Komentarz został zapisany', comment });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zapisu komentarza do zajęć:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zapisu komentarza' });
  } finally {
    client.release();
  }
});

router.put('/:id/resize', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const reportCourseId = req.body?.courseId;
  const courseId = getPlanEntryZajeciaId({ courseId: reportCourseId });
  const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
  const { previousDay, previousStartTime, endTime } = req.body || {};
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  const timePattern = /^(\d{2}):(\d{2})$/;
  const endMatch = typeof endTime === 'string' ? endTime.match(timePattern) : null;

  if (planId == null || courseId == null || (req.body?.planEntryId != null && planEntryId == null) || !allowedDays.includes(previousDay)
    || typeof previousStartTime !== 'string' || !timePattern.test(previousStartTime) || !endMatch) {
    return res.status(400).json({ error: 'Nieprawidłowe dane zmiany czasu trwania' });
  }

  const startMinutes = Number(previousStartTime.slice(0, 2)) * 60 + Number(previousStartTime.slice(3, 5));
  const endMinutes = Number(endMatch[1]) * 60 + Number(endMatch[2]);
  const duration = endMinutes - startMinutes;
  if (Number(previousStartTime.slice(0, 2)) > 23 || Number(endMatch[1]) > 23
    || Number(previousStartTime.slice(3, 5)) > 59 || Number(endMatch[2]) > 59
    || duration < 15 || duration % 15 !== 0) {
    return res.status(400).json({ error: 'Czas trwania musi wynosić co najmniej 15 minut i być wielokrotnością 15 minut' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const entryResult = await client.query(
      `SELECT id_plan_zajec, day_of_week, start_time
       FROM plan_zajec
       WHERE plan_id = $1 AND zajecia_id = $2
       FOR UPDATE`,
      [planId, courseId]
    );
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    const reportContent = reportResult.rows[0]?.zawartosc
      ? parseReportContent(reportResult.rows[0].zawartosc)
      : null;
    const reportEntries = Object.values(reportContent?.results || {})
      .flatMap((variant) => Array.isArray(variant?.plan) ? variant.plan : []);
    const reportEntry = reportEntries.find((entry) => planEntryId != null
      ? Number(entry.planEntryId) === planEntryId
      : String(entry.courseId) === String(reportCourseId)
        && entry.day === previousDay
        && String(entry.time || '').startsWith(previousStartTime));
    const normalizeDay = (value) => String(value || '')
      .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
      .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
    const matchingRows = entryResult.rows.filter((row) =>
      (planEntryId == null || Number(row.id_plan_zajec) === planEntryId)
      && String(row.start_time).slice(0, 5) === previousStartTime
      && normalizeDay(row.day_of_week) === normalizeDay(previousDay)
    );

    if (!reportEntry || !reportContent || matchingRows.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie można jednoznacznie wskazać zajęć do zmiany' });
    }

    await client.query(
      'UPDATE plan_zajec SET end_time = $2::time WHERE id_plan_zajec = $1',
      [matchingRows[0].id_plan_zajec, endTime]
    );
    let reportUpdated = false;
    reportEntries.forEach((entry) => {
      const matchesEntry = planEntryId != null
        ? Number(entry.planEntryId) === planEntryId
        : String(entry.courseId) === String(reportCourseId)
          && entry.day === previousDay
          && String(entry.time || '').startsWith(previousStartTime);
      if (!matchesEntry) return;
      entry.time = `${previousStartTime} - ${endTime}`;
      entry.duration = `${duration}min`;
      reportUpdated = true;
    });

    if (!reportUpdated) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
    }
    await client.query(
      'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
      [planId, JSON.stringify(reportContent)]
    );
    await client.query('COMMIT');
    return res.json({
      message: 'Czas trwania zajęć został zmieniony',
      day: previousDay,
      time: `${previousStartTime} - ${endTime}`,
      duration: `${duration}min`,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Błąd zmiany czasu trwania zajęć:', err);
    return res.status(500).json({ error: 'Błąd serwera podczas zmiany czasu trwania' });
  } finally {
    client.release();
  }
});

  router.put('/:id/width', async (req, res) => {
    const planId = toSafeInteger(req.params.id);
    const courseId = req.body?.courseId;
    const planEntryId = req.body?.planEntryId == null ? null : toSafeInteger(req.body.planEntryId);
    const widthWeight = Number(req.body?.widthWeight);
    if (planId == null || courseId == null || (req.body?.planEntryId != null && planEntryId == null)
      || !Number.isFinite(widthWeight) || widthWeight < 0.4 || widthWeight > 6) {
      return res.status(400).json({ error: 'Nieprawidłowa szerokość bloku' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const reportResult = await client.query(
        'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
        [planId]
      );
      if (!reportResult.rows[0]?.zawartosc) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Nie znaleziono raportu planu' });
      }

      const reportContent = parseReportContent(reportResult.rows[0].zawartosc);
      let entryUpdated = false;
      Object.values(reportContent.results || {}).forEach((variant) => {
        if (!Array.isArray(variant?.plan)) return;
        variant.plan.forEach((entry) => {
          if (planEntryId != null ? Number(entry.planEntryId) !== planEntryId : String(entry.courseId) !== String(courseId)) return;
          entry.widthWeight = Number(widthWeight.toFixed(2));
          entryUpdated = true;
        });
      });
      if (!entryUpdated) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Nie znaleziono zajęć w raporcie planu' });
      }

      await client.query(
        'UPDATE raport SET zawartosc = $2::jsonb WHERE plan_id_fk = $1',
        [planId, JSON.stringify(reportContent)]
      );
      await client.query('COMMIT');
      return res.json({ message: 'Szerokość bloku została zapisana', widthWeight: Number(widthWeight.toFixed(2)) });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Błąd zapisu szerokości bloku:', err);
      return res.status(500).json({ error: 'Błąd serwera podczas zapisu szerokości bloku' });
    } finally {
      client.release();
    }
  });

  router.get('/generate/progress/:id', (req, res) => {
    if (!/^[\w-]{1,100}$/.test(req.params.id)) {
      return res.status(400).json({ error: 'Nieprawidłowy identyfikator generowania' });
    }
    const progress = getGenerationProgress(req.params.id);
    if (!progress) return res.status(404).json({ error: 'Nie znaleziono postępu generowania' });
    const publicProgress = { ...progress };
    delete publicProgress.updatedAt;
    return res.json(publicProgress);
  });

  router.post('/generate', async (req, res) => {
  const progressId = req.body?.progressId;
  if (progressId != null && (typeof progressId !== 'string' || !/^[\w-]{1,100}$/.test(progressId))) {
    return res.status(400).json({ error: 'Nieprawidłowy identyfikator generowania' });
  }
  if (progressId) updateGenerationProgress(progressId, { status: 'running', stage: 'loading' });
  try {
    const startTime = process.hrtime();
    const result = await scheduler.generateAndSavePlan(req.body, pool, ({ stage, details }) => {
      updateGenerationProgress(progressId, { status: 'running', stage, details });
    });
    const endTime = process.hrtime(startTime);
    const generationTimeMs = (endTime[0] * 1000) + (endTime[1] / 1000000);

    // Dodaj czas generowania do statystyk każdego wariantu planu
    Object.values(result).forEach(planVariant => {
      if (planVariant.stats) {
        planVariant.stats.generationTimeMs = generationTimeMs;
      }
    });

    notifyPlanGenerated({ metadata: result.metadata || {}, variants: result }).catch(() => {});

    if (progressId) updateGenerationProgress(progressId, { status: 'completed', stage: 'completed' });
    res.json(result);
  } catch (error) {
    if (progressId) updateGenerationProgress(progressId, { status: 'failed', stage: 'failed' });
    console.error('Błąd generowania planu:', error);
    if (error.code === 'SOLVER_TIMEOUT') {
      res.status(408).json({ error: error.message });
    } else if (error.isUserInputError) {
      res.status(400).json({ error: error.message });
    } else {
      res.status(500).json({ error: 'Błąd serwera podczas generowania planu' });
    }
  }
});

router.get('/options', async (req, res) => {
    const normalizeStudyModeValue = (value) => {
        const normalized = String(value || '').trim().toUpperCase();
        if (normalized === 'NST' || normalized === 'NSTAC') return 'NSTAC';
        return 'STAC';
    };

    const { getSemesterNumbers } = require('../common/utils');
    try {
        const subjectsPlainRes = await pool.query("SELECT idprzedmiotu AS id, nazwa, semestr, tryb, specjalnosc, kierunek FROM przedmiot WHERE semestr IS NOT NULL AND semestr <> '' ORDER BY nazwa");
        const subjectAssignmentsRes = await pool.query(
            `SELECT
                z.przedmiot_id AS subject_id,
                ARRAY_AGG(DISTINCT COALESCE(z.wykladowca_id, p.wykladowca_id))
                    FILTER (WHERE COALESCE(z.wykladowca_id, p.wykladowca_id) IS NOT NULL) AS lecturer_ids,
                ARRAY_AGG(DISTINCT z.sala_id)
                    FILTER (WHERE z.sala_id IS NOT NULL) AS room_ids
             FROM zajecia z
             JOIN przedmiot p ON p.idprzedmiotu = z.przedmiot_id
             WHERE p.semestr IS NOT NULL AND p.semestr <> ''
             GROUP BY z.przedmiot_id`
        );
        const subjectAssignmentsById = new Map(
            subjectAssignmentsRes.rows.map((assignment) => [
                String(assignment.subject_id),
                {
                    lecturerIds: assignment.lecturer_ids || [],
                    roomIds: assignment.room_ids || [],
                },
            ])
        );
        const allSpecsRes = await pool.query("SELECT DISTINCT specjalnosc FROM przedmiot WHERE specjalnosc IS NOT NULL AND specjalnosc <> ''");
        const specializationAliases = {
            ASiSK: 'CTS',
            PBDiOU: 'IOSI',
            M3D: 'ISP',
            'ASiSK+M3D': 'CTS+ISP',
            'ASiSK+PBDiOU': 'CTS+IOSI',
            'ASiSK+PBDiOU+M3D': 'CTS+IOSI+ISP',
        };
        const normalizeSpecializationName = (value) => {
            if (!value) return '';
            const raw = String(value).trim();
            return raw
                .split('+')
                .map((part) => specializationAliases[part] || part)
                .join('+');
        };
        const allSpecializations = [...new Set([
            'IOSI', 'CTS', 'ISP',
            ...allSpecsRes.rows.map(r => normalizeSpecializationName(r.specjalnosc)),
            'CTS+ISP',
            'CTS+IOSI+ISP',
            'CTS+IOSI',
        ])];

        const subjectOptions = [];
        const semesterGroups = {};

        for (const s of subjectsPlainRes.rows) {
            const originalSemesters = getSemesterNumbers(s.semestr);
            const effectiveSemesters = originalSemesters;

            subjectOptions.push({
                value: s.id,
                label: s.nazwa,
                semestr: s.semestr,
                tryb: normalizeStudyModeValue(s.tryb),
                specjalnosc: s.specjalnosc,
                kierunek: s.kierunek,
                lecturerIds: subjectAssignmentsById.get(String(s.id))?.lecturerIds || [],
                roomIds: subjectAssignmentsById.get(String(s.id))?.roomIds || [],
            });

            const mode = normalizeStudyModeValue(s.tryb);

            for (const semestrValue of effectiveSemesters) {
                let spec = (s.specjalnosc || '').trim();
                const groupSemestrValue = String(semestrValue || '').trim();
                if (!groupSemestrValue) continue;

                // Specjalizacje są istotne tylko dla semestrów 5 i 6.
                // Dla pozostałych, traktujemy przedmioty ze specjalizacją jako ogólne.
                if (!['5', '6', '8'].includes(groupSemestrValue)) {
                    spec = '';
                }

                const key = `${groupSemestrValue}|${mode}`;
                if (!semesterGroups[key]) {
                    semesterGroups[key] = {
                        semestr: groupSemestrValue,
                        tryb: mode,
                        hasGeneralSubjects: false,
                        specializations: new Set(),
                    };
                }
                if (spec) {
                    semesterGroups[key].specializations.add(spec);
                } else {
                    semesterGroups[key].hasGeneralSubjects = true;
                }
            }
        }

        // Upewnij się, że wszystkie specjalności są dostępne jako opcje dla semestrów 5 i 6.
        for (const sem of ['5', '6', '8']) {
            for (const mode of ['STAC', 'NSTAC']) {
                const key = `${sem}|${mode}`;
                if (!semesterGroups[key]) {
                    semesterGroups[key] = {
                        semestr: sem,
                        tryb: mode,
                        hasGeneralSubjects: false,
                        specializations: new Set(),
                    };
                }
                allSpecializations.forEach(spec => semesterGroups[key].specializations.add(spec));
            }
        }

        // Upewnij się, że wszystkie semestry (1-8) istnieją jako opcje ogólne dla obu trybów.
        // To gwarantuje, że wykładowca zawsze może wybrać dowolny semestr, nawet jeśli nie ma jeszcze do niego przedmiotów.
        for (const sem of ['1', '2', '3', '4', '5', '6', '7', '8']) {
            for (const mode of ['STAC', 'NSTAC']) {
                const key = `${sem}|${mode}`;
                if (!semesterGroups[key]) {
                    semesterGroups[key] = {
                        semestr: sem,
                        tryb: mode,
                        hasGeneralSubjects: true, // Utwórz jako opcję ogólną
                        specializations: new Set(),
                    };
                } else if (semesterGroups[key].specializations.size === 0 && !semesterGroups[key].hasGeneralSubjects) {
                    // Jeśli grupa istnieje, ale jest pusta, oznacz ją do utworzenia jako ogólna
                    semesterGroups[key].hasGeneralSubjects = true;
                }
            }
        }

        const semesterOptions = [];
        Object.values(semesterGroups).forEach(group => {
            if (group.specializations.size > 0) {
                [...group.specializations].sort().forEach(spec => semesterOptions.push({ label: `Semestr ${group.semestr} / ${spec} (${group.tryb})`, value: `${group.semestr}|${group.tryb}|${spec}` }));
            }
            if (group.hasGeneralSubjects) {
                semesterOptions.push({ label: `Semestr ${group.semestr} (${group.tryb})`, value: `${group.semestr}|${group.tryb}|` });
            }
        });

        if (!semesterOptions.some(option => option.value === '1|STAC|IDSI')) {
          semesterOptions.push({ label: 'Semestr 1 (IDSI / STAC)', value: '1|STAC|IDSI' });
        }
 
        semesterOptions.sort((a, b) => a.label.localeCompare(b.label));
 
        const timeLabels = [];
        // Generuj etykiety godzinowe od 8:00 do 21:00.
        // Widok planu użyje tego do zbudowania siatki godzinowej.
        for (let hour = 8; hour <= 21; hour++) {
            timeLabels.push(`${String(hour).padStart(2, '0')}:00`);
        }

        const lecturersRes = await pool.query("SELECT idwykladowca AS id, imie, nazwisko, tytul_naukowy FROM wykladowca ORDER BY nazwisko, imie");
        const lecturerOptions = lecturersRes.rows.map(l => ({
            value: l.id,
            label: `${l.tytul_naukowy || ''} ${l.imie || ''} ${l.nazwisko || ''}`.trim().replace(/,$/, '') || `Wykładowca ${l.id}`,
            imie: l.imie || '',
            nazwisko: l.nazwisko || '',
        }));
 
        const roomsRes = await pool.query("SELECT id_sala AS id, nazwa, budynek FROM sala ORDER BY nazwa");
        const roomOptions = roomsRes.rows.map(r => ({ value: r.id, label: r.nazwa ? `${r.nazwa} (${r.budynek || 'N/A'})` : `Sala ${r.id}` }));
 
        res.json({ semesterOptions, lecturerOptions, roomOptions, subjectOptions, timeLabels });
 
    } catch (err) {
        console.error('Błąd pobierania opcji dla planisty:', err.message);
        res.status(500).json({ error: 'Błąd serwera podczas pobierania opcji dla planisty' });
    }
});

router.post('/manual', async (req, res) => {
  const semester = String(req.body?.semester || '').trim();
  const studyMode = String(req.body?.studyMode || '').trim().toUpperCase();
  const specialization = String(req.body?.specialization || '').trim();
  if (!/^\d{1,2}$/.test(semester) || Number(semester) < 1 || Number(semester) > 12
    || !['STAC', 'NSTAC'].includes(studyMode)) {
    return res.status(400).json({ error: 'Wybierz prawidłowy semestr i tryb studiów.' });
  }
  if (semester === '1' && !['INF', 'IDSI'].includes(normalizePlanSpecialization(specialization))) {
    return res.status(400).json({ error: 'Dla semestru 1 wybierz kierunek INF albo IDSI.' });
  }

  const planKey = `${semester}|${specialization || 'Ogólne'}|${studyMode}`;
  const planData = {
    results: {
      [planKey]: { plan: [], unscheduled: [], stats: null, columnWidths: {}, activeDays: [] },
    },
    unscheduled: [],
    stats: {},
    metadata: { manual: true, semester, studyMode, specialization },
  };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingPlanResult = await client.query(
      `SELECT p.id_plan, r.zawartosc
       FROM plan p
       JOIN raport r ON r.plan_id_fk = p.id_plan
       WHERE r.zawartosc->'metadata'->>'manual' = 'true'
         AND r.zawartosc->'metadata'->>'semester' = $1
         AND r.zawartosc->'metadata'->>'studyMode' = $2
         AND COALESCE(r.zawartosc->'metadata'->>'specialization', '') = $3
       ORDER BY p.data_utworzenia DESC
       LIMIT 1
       FOR UPDATE OF p`,
      [semester, studyMode, specialization]
    );
    const removedGeneratedPlans = await removeGeneratedPlanVariant(client, semester, studyMode, specialization);
    if (existingPlanResult.rows.length > 0) {
      const existingPlanId = existingPlanResult.rows[0].id_plan;
      await synchronizeSharedLecturesFromCounterparts(client, { semester, studyMode, specialization });
      const refreshedReportResult = await client.query(
        'SELECT zawartosc FROM raport WHERE plan_id_fk = $1',
        [existingPlanId]
      );
      const existingReport = parseReportContent(refreshedReportResult.rows[0].zawartosc);
      await client.query('COMMIT');
      return res.json({
        planId: existingPlanId,
        planKey,
        plan: existingReport.results,
        removedGeneratedPlans,
      });
    }

    const creatorLogin = String(req.body?.createdBy || '').trim();
    const creatorResult = creatorLogin
      ? await client.query('SELECT id FROM uzytkownicy WHERE login = $1', [creatorLogin])
      : { rows: [] };
    const planResult = await client.query(
      `INSERT INTO plan (data_utworzenia, opis, wygenerowany_przez)
       VALUES (CURRENT_TIMESTAMP, $1, $2) RETURNING id_plan`,
      [
        `Plan ręczny: semestr ${semester} (${studyMode})`,
        creatorResult.rows[0]?.id ?? null,
      ]
    );
    const planId = planResult.rows[0].id_plan;
    await client.query(
      'INSERT INTO raport (plan_id_fk, zawartosc) VALUES ($1, $2::jsonb)',
      [planId, JSON.stringify(planData)]
    );
    await synchronizeSharedLecturesFromCounterparts(client, { semester, studyMode, specialization });
    const refreshedReportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1',
      [planId]
    );
    const refreshedReport = parseReportContent(refreshedReportResult.rows[0].zawartosc);
    await client.query('COMMIT');
    return res.status(201).json({ planId, planKey, plan: refreshedReport.results, removedGeneratedPlans });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd tworzenia planu ręcznego:', error);
    return res.status(500).json({ error: 'Nie udało się utworzyć pustego planu.' });
  } finally {
    client.release();
  }
});

router.get('/manual/options', async (req, res) => {
  const semester = String(req.query?.semester || '').trim();
  const studyMode = String(req.query?.studyMode || '').trim().toUpperCase();
  const specialization = String(req.query?.specialization || '').trim();
  if (!semester || !['STAC', 'NSTAC'].includes(studyMode)) {
    return res.status(400).json({ error: 'Wybierz semestr i tryb studiów.' });
  }

  try {
    const result = await pool.query(
      `SELECT z.idzajecia AS "courseId", p.idprzedmiotu AS "subjectId", p.nazwa AS name,
              z.typ AS type, p.semestr, p.tryb, p.specjalnosc AS specialization,
              z.czas AS "classDuration",
              z.grupa AS "groupId", z.data_rozpoczecia, z.data_zakonczenia,
              z.tydzien_od, z.tydzien_do, z.cykl_tygodniowy, z.dozwolone_dni AS "allowedDays",
              COALESCE(z.wykladowca_id, p.wykladowca_id) AS "lecturerId",
              COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', NULLIF(BTRIM(w.tytul_naukowy), ''), NULLIF(BTRIM(w.imie), ''), NULLIF(BTRIM(w.nazwisko), ''))), ''), 'Brak wykładowcy') AS lecturer,
              z.sala_id AS "roomId", s.nazwa AS room,
              array_agg(DISTINCT gd.nazwa) FILTER (WHERE gd.nazwa IS NOT NULL) AS groups
       FROM zajecia z
       JOIN przedmiot p ON z.przedmiot_id = p.idprzedmiotu
       LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, p.wykladowca_id) = w.idwykladowca
       LEFT JOIN sala s ON z.sala_id = s.id_sala
       LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
       LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
       GROUP BY z.idzajecia, p.idprzedmiotu, w.imie, w.nazwisko, w.tytul_naukowy, s.nazwa
       ORDER BY p.nazwa, z.typ, z.idzajecia`
    );
    const normalizeMode = (value) => ['NST', 'NSTAC'].includes(String(value || '').trim().toUpperCase()) ? 'NSTAC' : 'STAC';
    const courses = result.rows.filter((course) => {
      if (normalizeMode(course.tryb) !== studyMode || !getSemesterNumbers(course.semestr).includes(semester)) return false;
      return matchesManualPlanSpecialization(course.specialization, specialization, semester);
    }).map((course) => {
      const rawDuration = String(course.classDuration || '');
      const durationMatch = rawDuration.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
      const durationMinutes = durationMatch
        ? Number(durationMatch[1]) * 60 + Number(durationMatch[2])
        : 0;
      const duration = durationMinutes >= 15 && durationMinutes <= 720
        ? Math.max(15, Math.round(durationMinutes / 15) * 15)
        : 90;
      return { ...course, duration, group: course.groups?.length ? course.groups : (course.groupId == null ? [] : [String(course.groupId)]) };
    });
    const roomResult = await pool.query('SELECT id_sala AS value, nazwa, budynek FROM sala ORDER BY nazwa');
    const roomOptions = roomResult.rows.map((room) => ({
      value: room.value,
      label: room.nazwa ? `${room.nazwa} (${room.budynek || 'N/A'})` : `Sala ${room.value}`,
    }));
    return res.json({ courses, roomOptions });
  } catch (error) {
    console.error('Błąd pobierania katalogu zajęć dla planu ręcznego:', error);
    return res.status(500).json({ error: 'Nie udało się pobrać zajęć do ręcznego planowania.' });
  }
});

router.get('/manual/lecturer-schedule', async (req, res) => {
  const lecturerId = toSafeInteger(req.query?.lecturerId);
  const excludePlanId = toSafeInteger(req.query?.excludePlanId);
  const studyMode = String(req.query?.studyMode || '');
  if (lecturerId == null || excludePlanId == null) {
    return res.status(400).json({ error: 'Wybierz wykładowcę i plan ręczny.' });
  }

  try {
    const [lecturerCourses, planReports] = await Promise.all([
      pool.query(
        `SELECT z.idzajecia AS "courseId"
         FROM zajecia z
         JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
         WHERE COALESCE(z.wykladowca_id, pr.wykladowca_id) = $1`,
        [lecturerId]
      ),
      pool.query(
        `SELECT p.id_plan, p.data_utworzenia, r.zawartosc
         FROM plan p
         JOIN raport r ON r.plan_id_fk = p.id_plan
         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`
      ),
    ]);
    const lecturerCourseIds = lecturerCourses.rows.map((row) => Number(row.courseId)).filter(Number.isSafeInteger);
    const currentSelections = getCurrentPlanSelections(planReports.rows)
      .filter((selection) => !studyMode || selection.studyMode === normalizePlanStudyMode(studyMode));
    const currentPlanIds = [...new Set(currentSelections
      .map((selection) => Number(selection.planId))
      .filter(Number.isSafeInteger))]
      .filter((id) => id !== excludePlanId);
    const scheduledEntries = currentPlanIds.length > 0
      ? (await pool.query(
        `SELECT DISTINCT pz.day_of_week AS day,
                pz.start_time::text AS "startTime", pz.end_time::text AS "endTime",
                pr.semestr AS semester
         FROM plan_zajec pz
         JOIN zajecia z ON z.idzajecia = pz.zajecia_id
         JOIN przedmiot pr ON pr.idprzedmiotu = z.przedmiot_id
         WHERE COALESCE(z.wykladowca_id, pr.wykladowca_id) = $1
           AND pz.plan_id = ANY($2::int[])
         ORDER BY day, "startTime"`,
        [lecturerId, currentPlanIds]
      )).rows
      : [];
    const generatedEntries = lecturerCourseIds.length > 0
      ? getCurrentGeneratedPlanLecturerEntries(planReports.rows, lecturerCourseIds, { studyMode })
      : [];
    const entriesBySlot = new Map();
    [...scheduledEntries, ...generatedEntries].forEach((entry) => {
      const normalizedDay = String(entry.day || '').trim().toLocaleLowerCase('pl-PL');
      const key = `${normalizedDay}|${String(entry.startTime).slice(0, 5)}|${String(entry.endTime).slice(0, 5)}`;
      entriesBySlot.set(key, entry);
    });
    return res.json({ entries: [...entriesBySlot.values()] });
  } catch (error) {
    console.error('Błąd pobierania zaplanowanych godzin wykładowcy:', error);
    return res.status(500).json({ error: 'Nie udało się pobrać zaplanowanych godzin wykładowcy.' });
  }
});

router.post('/:id/manual/synchronize', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const planKey = String(req.body?.planKey || '');
  if (planId == null || !planKey) {
    return res.status(400).json({ error: 'Nieprawidłowy plan ręczny.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono planu.' });
    }

    const report = parseReportContent(reportResult.rows[0].zawartosc);
    if (!report.metadata?.manual || !report.results?.[planKey]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Wybrany plan nie jest zapisanym planem ręcznym.' });
    }

    await synchronizeSharedLecturesFromCounterparts(client, {
      semester: String(report.metadata.semester || ''),
      studyMode: normalizePlanStudyMode(report.metadata.studyMode),
      specialization: report.metadata.specialization || '',
    });
    const refreshedResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1',
      [planId]
    );
    const refreshedReport = parseReportContent(refreshedResult.rows[0].zawartosc);
    await client.query('COMMIT');
    return res.json({ [planKey]: refreshedReport.results[planKey] });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd synchronizacji bloków w zapisanym planie ręcznym:', error);
    return res.status(500).json({ error: 'Nie udało się zsynchronizować bloków planu ręcznego.' });
  } finally {
    client.release();
  }
});

router.post('/:id/manual-entry', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const courseId = toSafeInteger(req.body?.courseId);
  const roomId = req.body?.roomId == null || req.body.roomId === '' ? null : toSafeInteger(req.body.roomId);
  const day = req.body?.day;
  const startTime = req.body?.startTime;
  const duration = Number(req.body?.duration);
  const planKey = String(req.body?.planKey || '');
  const allowedDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
  if (planId == null || courseId == null || (req.body?.roomId != null && req.body.roomId !== '' && roomId == null)
    || !allowedDays.includes(day) || !/^\d{2}:\d{2}$/.test(startTime || '')
    || !Number.isInteger(duration) || duration < 15 || duration > 720 || duration % 15 !== 0) {
    return res.status(400).json({ error: 'Nieprawidłowe dane ręcznie dodawanych zajęć.' });
  }
  const [hours, minutes] = startTime.split(':').map(Number);
  const startMinutes = hours * 60 + minutes;
  if (hours > 23 || minutes > 59 || startMinutes + duration > 24 * 60) {
    return res.status(400).json({ error: 'Godzina zajęć wykracza poza zakres doby.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      `SELECT r.zawartosc, p.selected_semesters AS "selectedSemesters"
       FROM raport r JOIN plan p ON p.id_plan = r.plan_id_fk
       WHERE r.plan_id_fk = $1 FOR UPDATE OF r, p`,
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono planu.' });
    }
    const report = parseReportContent(reportResult.rows[0].zawartosc);
    const variant = report.results?.[planKey];
    const isManualPlan = Boolean(report.metadata?.manual);
    if (!variant || !Array.isArray(variant.plan)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Nie znaleziono wybranego wariantu planu.' });
    }
    if (!isManualPlan) {
      const isUnscheduled = (variant.unscheduled || []).some((item) => (
        [item.sourceId, item.courseId, item.id, item.zajecia_id].some((id) => id != null
          && (String(id) === String(courseId) || String(id).startsWith(`${courseId}-`)))
      ));
      if (!isUnscheduled) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Wybrane zajęcia nie są niezaplanowane w tym wariancie.' });
      }
    }
    if (variant.plan.some((entry) => Number(entry.courseId) === courseId)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Te zajęcia są już dodane do planu.' });
    }

    const courseResult = await client.query(
      `SELECT z.idzajecia AS "courseId", p.idprzedmiotu AS "subjectId", p.nazwa AS name,
              z.typ AS type, p.semestr, p.tryb, p.specjalnosc AS specialization,
              z.grupa AS "groupId", z.data_rozpoczecia, z.data_zakonczenia,
              z.tydzien_od, z.tydzien_do, z.cykl_tygodniowy,
              (SELECT COUNT(DISTINCT g.student_id)::int FROM grupa g WHERE g.zajecia_id = z.idzajecia) AS "studentCount",
              (SELECT array_agg(DISTINCT gd.nazwa)
               FROM zajecia_grupy zg JOIN grupy_dziekanskie gd ON gd.id_grupy = zg.grupa_id
               WHERE zg.zajecia_id = z.idzajecia) AS groups,
              COALESCE(z.wykladowca_id, p.wykladowca_id) AS "lecturerId",
              COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', NULLIF(BTRIM(w.tytul_naukowy), ''), NULLIF(BTRIM(w.imie), ''), NULLIF(BTRIM(w.nazwisko), ''))), ''), 'Brak wykładowcy') AS lecturer,
              s.nazwa AS room
       FROM zajecia z JOIN przedmiot p ON z.przedmiot_id = p.idprzedmiotu
       LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, p.wykladowca_id) = w.idwykladowca
       LEFT JOIN sala s ON s.id_sala = $2
       WHERE z.idzajecia = $1`,
      [courseId, roomId]
    );
    if (courseResult.rows.length !== 1) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono wybranych zajęć.' });
    }
    const course = courseResult.rows[0];
    const [variantSemester = '', variantSpecialization = '', variantMode = ''] = planKey.split('|');
    const planSemester = String(isManualPlan ? report.metadata.semester : variantSemester).trim();
    const planMode = String(isManualPlan ? report.metadata.studyMode : variantMode).trim().toUpperCase();
    if (normalizePlanStudyMode(course.tryb) !== planMode || !getSemesterNumbers(course.semestr).includes(planSemester)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Wybrane zajęcia nie należą do semestru i trybu tego planu.' });
    }
    const planSpec = normalizePlanSpecialization(
      isManualPlan ? report.metadata.specialization : variantSpecialization
    );
    if (!matchesManualPlanSpecialization(course.specialization, planSpec, planSemester)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Wybrane zajęcia nie należą do specjalności tego planu.' });
    }
    const candidate = {
      ...course,
      planId,
      day,
      time: `${startTime} - ${formatPlanTime(startMinutes + duration)}`,
      duration,
      roomId,
      semester: planSemester,
      studyMode: normalizePlanStudyMode(planMode),
      group: course.groups?.length ? course.groups : (course.groupId == null ? [] : [String(course.groupId)]),
    };
    const isCommonCourse = getSharedPlanSpecializations(
      planSemester,
      course.specialization,
      course.type
    ).length > 0;
    const targetVariants = isManualPlan
      ? [variant]
      : Object.values(report.results).filter((candidateVariant) => (
        (candidateVariant.unscheduled || []).some((item) => (
          [item.sourceId, item.courseId, item.id, item.zajecia_id].some((id) => id != null
            && (String(id) === String(courseId) || String(id).startsWith(`${courseId}-`)))
        ))
      ));
    const insertResult = await client.query(
      `INSERT INTO plan_zajec (plan_id, sala_id, zajecia_id, day_of_week, start_time, end_time)
       VALUES ($1, $2, $3, $4, $5::time, $6::time) RETURNING id_plan_zajec`,
      [planId, roomId, courseId, day, startTime, formatPlanTime(startMinutes + duration)]
    );
    const entry = {
      ...candidate,
      planEntryId: insertResult.rows[0].id_plan_zajec,
      courseId,
      name: course.name,
      fullName: course.name,
      type: course.type,
      specialization: course.specialization,
      specjalnosc: course.specialization,
      lecturer: course.lecturer,
      room: roomId == null ? '' : course.room,
      roomId,
      group: candidate.group,
      ...(!isManualPlan ? { manuallyAdded: true } : {}),
    };
    const updatedVariantCount = targetVariants.length;
    if (isManualPlan) {
      variant.plan.push(entry);
    } else {
      targetVariants.forEach((candidateVariant) => {
        const unscheduledEntry = (candidateVariant.unscheduled || []).find((item) => (
          [item.sourceId, item.courseId, item.id, item.zajecia_id].some((id) => id != null
            && (String(id) === String(courseId) || String(id).startsWith(`${courseId}-`)))
        ));
        if (!(candidateVariant.plan || []).some((item) => (
          String(item.sourceId ?? item.courseId ?? item.id ?? item.zajecia_id) === String(courseId)
        ))) {
          candidateVariant.plan.push({ ...entry });
        }
        candidateVariant.unscheduled = (candidateVariant.unscheduled || []).filter((item) => (
          ![item.sourceId, item.courseId, item.id, item.zajecia_id].some((id) => id != null
            && (String(id) === String(courseId) || String(id).startsWith(`${courseId}-`)))
        ));
        candidateVariant.stats = addScheduledHardConstraint(
          candidateVariant.stats,
          getScheduledHardConstraintWeight(unscheduledEntry, course),
          candidateVariant.unscheduled.length,
          unscheduledEntry ? 1 : 0
        );
        candidateVariant.stats = calculateGeneratedPlanSoftStats(candidateVariant.stats, candidateVariant.plan);
      });
    }
    if (isCommonCourse && isManualPlan) {
      await synchronizeSharedLecture(client, {
        sourcePlanId: planId,
        sourceEntry: entry,
        semester: planSemester,
        studyMode: planMode,
        sourceSpecialization: planSpec,
      });
    }
    if (!isManualPlan) {
      report.unscheduled = (report.unscheduled || []).filter((item) => (
        ![item.sourceId, item.courseId, item.id, item.zajecia_id].some((id) => id != null
          && (String(id) === String(courseId) || String(id).startsWith(`${courseId}-`)))
      ));
    }
    await saveManualPlanReport(client, planId, report);
    await client.query('COMMIT');
    const statsByVariant = Object.fromEntries(Object.entries(report.results)
      .filter(([, candidateVariant]) => targetVariants.includes(candidateVariant))
      .map(([key, candidateVariant]) => [key, candidateVariant.stats]));
    return res.status(201).json({
      entry,
      synchronized: isCommonCourse,
      updatedVariantCount,
      statsByVariant,
      hardStatsByVariant: statsByVariant,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd dodawania ręcznych zajęć:', error);
    return res.status(500).json({ error: 'Nie udało się dodać zajęć do planu.' });
  } finally {
    client.release();
  }
});

router.delete('/:id/manual-entry/:entryId', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const entryId = toSafeInteger(req.params.entryId);
  if (planId == null || entryId == null) return res.status(400).json({ error: 'Nieprawidłowy plan lub wpis.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query('SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE', [planId]);
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono planu.' });
    }
    const report = parseReportContent(reportResult.rows[0].zawartosc);
    if (!report.metadata?.manual) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Tylko wpisy z planu ręcznego można usuwać tą operacją.' });
    }
    const removedEntries = [];
    let removed = false;
    Object.values(report.results || {}).forEach((variant) => {
      const before = variant.plan?.length || 0;
      removedEntries.push(...(variant.plan || []).filter((entry) => Number(entry.planEntryId) === entryId));
      variant.plan = (variant.plan || []).filter((entry) => Number(entry.planEntryId) !== entryId);
      if (variant.plan.length < before) removed = true;
    });
    if (!removed) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono wpisu planu.' });
    }
    await client.query('DELETE FROM plan_zajec WHERE plan_id = $1 AND id_plan_zajec = $2', [planId, entryId]);
    await saveManualPlanReport(client, planId, report);
    const sharedEntries = removedEntries.filter((entry) => getSharedLectureTargets(
      report.metadata.semester,
      entry,
      report.metadata.specialization
    ).length > 0);
    const synchronizedRemoval = await removeSharedLecturesFromCounterparts(client, {
      semester: String(report.metadata.semester || ''),
      studyMode: normalizePlanStudyMode(report.metadata.studyMode),
      specialization: report.metadata.specialization,
      courseIds: sharedEntries.map((entry) => entry.courseId ?? entry.sourceId),
      targetSpecializations: [...new Set(sharedEntries.flatMap((entry) => getSharedLectureTargets(
        report.metadata.semester,
        entry,
        report.metadata.specialization
      )))],
    });
    await client.query('COMMIT');
    return res.json({ message: 'Usunięto zajęcia z planu.', synchronized: synchronizedRemoval });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd usuwania ręcznych zajęć:', error);
    return res.status(500).json({ error: 'Nie udało się usunąć zajęć z planu.' });
  } finally {
    client.release();
  }
});

router.delete('/:id/manual-entries', async (req, res) => {
  const planId = toSafeInteger(req.params.id);
  const planKey = String(req.body?.planKey || '');
  if (planId == null || !planKey) {
    return res.status(400).json({ error: 'Nieprawidłowy plan ręczny.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reportResult = await client.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE',
      [planId]
    );
    if (!reportResult.rows[0]?.zawartosc) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Nie znaleziono planu.' });
    }

    const report = parseReportContent(reportResult.rows[0].zawartosc);
    const variant = report.results?.[planKey];
    if (!report.metadata?.manual || !variant || !Array.isArray(variant.plan)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Wybrany plan nie jest planem ręcznym.' });
    }

    const sharedEntries = variant.plan.filter((entry) => getSharedLectureTargets(
      report.metadata.semester,
      entry,
      report.metadata.specialization
    ).length > 0);
    variant.plan = [];
    variant.unscheduled = [];
    variant.stats = null;
    variant.columnWidths = {};
    variant.activeDays = [];

    await client.query('DELETE FROM plan_zajec WHERE plan_id = $1', [planId]);
    await saveManualPlanReport(client, planId, report);
    const synchronizedRemoval = await removeSharedLecturesFromCounterparts(client, {
      semester: String(report.metadata.semester || ''),
      studyMode: normalizePlanStudyMode(report.metadata.studyMode),
      specialization: report.metadata.specialization,
      courseIds: sharedEntries.map((entry) => entry.courseId ?? entry.sourceId),
      targetSpecializations: [...new Set(sharedEntries.flatMap((entry) => getSharedLectureTargets(
        report.metadata.semester,
        entry,
        report.metadata.specialization
      )))],
    });
    await client.query('COMMIT');
    return res.json({ planId, planKey, plan: report.results, synchronized: synchronizedRemoval });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Błąd czyszczenia planu ręcznego:', error);
    return res.status(500).json({ error: 'Nie udało się wyczyścić planu ręcznego.' });
  } finally {
    client.release();
  }
});

router.get('/wykladowca/by-user/:userId', async (req, res) => {
    const { userId } = req.params;
    const idNum = parseInt(userId, 10);
    if (isNaN(idNum)) {
        return res.status(400).json({ error: 'Nieprawidłowy ID użytkownika' });
    }
    const client = await pool.connect();
    try {
        // First, try to get the lecturer profile directly. This is the most common case.
        let lecturerProfile = await client.query(
            'SELECT * FROM wykladowca WHERE Uzytkownicy_id = $1',
            [idNum]
        );

        if (lecturerProfile.rows.length > 0) {
            return res.json(lecturerProfile.rows[0]);
        }

        // If profile is not found, check the user account.
        const userAccount = await client.query(
            "SELECT id, lower(rola) as rola FROM uzytkownicy WHERE id = $1",
            [idNum]
        );

        // If no user account exists, we cannot proceed.
        if (userAccount.rows.length === 0) {
            return res.status(404).json({ message: 'Nie znaleziono konta użytkownika dla podanego ID.' });
        }

        // --- Self-healing logic ---
        await client.query('BEGIN');

        if (userAccount.rows[0].rola !== 'wykladowca') {
            await client.query("UPDATE uzytkownicy SET rola = 'wykladowca' WHERE id = $1", [idNum]);
        }
        // Sprawdź, czy profil już istnieje, aby uniknąć błędu z ON CONFLICT, jeśli brakuje ograniczenia UNIQUE
        const existingProfile = await client.query('SELECT 1 FROM wykladowca WHERE uzytkownicy_id = $1', [idNum]);
        if (existingProfile.rows.length === 0) {
            // Jeśli profil nie istnieje, wstaw go
            await client.query(
                'INSERT INTO wykladowca (uzytkownicy_id, imie, nazwisko, tytul_naukowy) VALUES ($1, NULL, NULL, NULL)',
                [idNum]
            );
        }
        await client.query('COMMIT');

        const finalProfile = await client.query('SELECT * FROM wykladowca WHERE Uzytkownicy_id = $1', [idNum]);
        if (finalProfile.rows.length > 0) return res.json(finalProfile.rows[0]);

        throw new Error('Nie udało się utworzyć profilu wykładowcy po próbie naprawy danych.');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {}); // Rollback on any error
        console.error('Błąd pobierania lub naprawy profilu wykładowcy:', err);
        res.status(500).json({ error: 'Błąd serwera podczas pobierania profilu wykładowcy.', details: err.message });
    } finally {
        client.release();
    }
});
router.get('/availability/proposals', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT p.wykladowca_id, w.imie, w.nazwisko, w.tytul_naukowy,
                    p.rok_akademicki, p.semestr_numer, p.tryb_studiow, p.specjalnosc,
                    p.availability, p.submitted_at
             FROM wykladowca_availability_proposed AS p
             JOIN wykladowca AS w ON w.idwykladowca = p.wykladowca_id
             ORDER BY p.submitted_at DESC NULLS LAST, w.nazwisko ASC, w.imie ASC`
        );
        res.json({ proposals: result.rows });
    } catch (err) {
        console.error('Błąd pobierania zgłoszeń dostępności:', err);
        res.status(500).json({ error: 'Nie udało się pobrać zgłoszeń dostępności.' });
    }
});

router.get('/wykladowca/:id/availability', async (req, res) => {
    const { id } = req.params;
    const { rok_akademicki, semestr_numer, tryb_studiow, specjalnosc } = req.query;
    const idNum = parseInt(id, 10);
    if (isNaN(idNum)) {
        return res.status(400).json({ error: 'Nieprawidłowy ID wykładowcy' });
    }

    const safeParse = (json) => {
        if (!json) return {};
        if (typeof json === 'object') return json; // It's already an object
        try {
            return JSON.parse(json);
        } catch (e) {
            console.error('Błąd parsowania JSON z dostępnością:', json, e);
            return {};
        }
    };
    try {
        if (rok_akademicki && semestr_numer && tryb_studiow) {
            const spec = String(specjalnosc || '').trim();
            // Pobierz dla konkretnego semestru (dla widoku wykładowcy)
            const approvedRes = await pool.query(
                'SELECT availability FROM wykladowca_availability WHERE wykladowca_id = $1 AND rok_akademicki = $2 AND semestr_numer = $3 AND tryb_studiow = $4 AND specjalnosc = $5',
                [idNum, rok_akademicki, semestr_numer, tryb_studiow, spec]
            );
            const proposedRes = await pool.query(
                'SELECT availability, submitted_at FROM wykladowca_availability_proposed WHERE wykladowca_id = $1 AND rok_akademicki = $2 AND semestr_numer = $3 AND tryb_studiow = $4 AND specjalnosc = $5',
                [idNum, rok_akademicki, semestr_numer, tryb_studiow, spec]
            );

            return res.json({
                approved: approvedRes.rows.length > 0 ? safeParse(approvedRes.rows[0].availability) : {},
                proposed: proposedRes.rows.length > 0 ? {
                    availability: safeParse(proposedRes.rows[0].availability),
                    submitted_at: proposedRes.rows[0].submitted_at,
                } : null,
            });
        } else {
            // Pobierz wszystkie dla danego wykładowcy (dla widoku planisty)
            const approvedRes = await pool.query(
                'SELECT rok_akademicki, semestr_numer, tryb_studiow, specjalnosc, availability FROM wykladowca_availability WHERE wykladowca_id = $1',
                [idNum]
            );
            const proposedRes = await pool.query(
                'SELECT rok_akademicki, semestr_numer, tryb_studiow, specjalnosc, availability, submitted_at FROM wykladowca_availability_proposed WHERE wykladowca_id = $1',
                [idNum]
            );

            const allAvailabilities = {};

            const normalizeAcademicYear = (value) => {
                if (value == null) return '';
                const normalized = String(value).trim().replace(/\/{2,}/g, '/');
                const match = normalized.match(/^(\d{4})\/+(.+)$/);
                if (!match) return normalized;

                const startYear = Number(match[1]);
                const tail = String(match[2]).replace(/[^\d]/g, '');

                if (!Number.isFinite(startYear) || !tail) return normalized;

                if (tail.length <= 2) {
                    return `${startYear}/${startYear + 1}`;
                }

                const secondYear = Number(tail.slice(0, 4));
                if (Number.isFinite(secondYear) && secondYear >= startYear && secondYear <= startYear + 10) {
                    return `${startYear}/${startYear + 1}`;
                }

                return `${startYear}/${startYear + 1}`;
            };

            approvedRes.rows.forEach(row => {
                const normalizedYear = normalizeAcademicYear(row.rok_akademicki);
                const key = `${normalizedYear}|${row.semestr_numer}|${row.tryb_studiow}|${row.specjalnosc || ''}`;
                if (!allAvailabilities[key]) {
                    allAvailabilities[key] = { rok_akademicki: normalizedYear, semestr_numer: row.semestr_numer, tryb_studiow: row.tryb_studiow, specjalnosc: row.specjalnosc || null, approved: null, proposed: null };
                }
                allAvailabilities[key].approved = safeParse(row.availability);
            });

            proposedRes.rows.forEach(row => {
                const normalizedYear = normalizeAcademicYear(row.rok_akademicki);
                const key = `${normalizedYear}|${row.semestr_numer}|${row.tryb_studiow}|${row.specjalnosc || ''}`;
                if (!allAvailabilities[key]) {
                    allAvailabilities[key] = { rok_akademicki: normalizedYear, semestr_numer: row.semestr_numer, tryb_studiow: row.tryb_studiow, specjalnosc: row.specjalnosc || null, approved: {}, proposed: null };
                }
                allAvailabilities[key].proposed = {
                    availability: safeParse(row.availability),
                    submitted_at: row.submitted_at,
                };
            });

            // Uzupełnij o brakujące semestry z domyślnej siatki dla bieżącego roku akademickiego.
            const getCurrentAcademicYear = () => {
                const now = new Date();
                const year = now.getFullYear();
                const month = now.getMonth(); // 0-11
                if (month >= 9) return `${year}/${year + 1}`;
                return `${year - 1}/${year}`;
            };
            const currentYear = getCurrentAcademicYear();
            const defaultSemesters = [1, 2, 3, 4, 5, 6, 7, 8];
            const defaultModes = ['STAC', 'NSTAC'];

            const specRes = await pool.query("SELECT DISTINCT specjalnosc FROM przedmiot WHERE specjalnosc IS NOT NULL AND specjalnosc <> ''");
            const specializationAliases = {
                ASiSK: 'CTS',
                PBDiOU: 'IOSI',
                M3D: 'ISP',
                'ASiSK+M3D': 'CTS+ISP',
                'ASiSK+PBDiOU': 'CTS+IOSI',
                'ASiSK+PBDiOU+M3D': 'CTS+IOSI+ISP',
            };
            const normalizeSpecializationName = (value) => {
                if (!value) return '';
                const raw = String(value).trim();
                return raw
                    .split('+')
                    .map((part) => specializationAliases[part] || part)
                    .join('+');
            };
            const allSpecializations = [...new Set([
                'IOSI', 'CTS', 'ISP',
                ...specRes.rows.map(r => normalizeSpecializationName(r.specjalnosc)),
            ])];

            defaultModes.forEach(mode => {
                defaultSemesters.forEach(sem => {
                    const semStr = String(sem);
                    if (sem === 5 || sem === 6) {
                        const generalKey = `${currentYear}|${semStr}|${mode}|`;
                        if (!allAvailabilities[generalKey]) {
                            allAvailabilities[generalKey] = { rok_akademicki: currentYear, semestr_numer: semStr, tryb_studiow: mode, specjalnosc: null, approved: {}, proposed: null };
                        }
                        allSpecializations.forEach(spec => {
                            const specKey = `${currentYear}|${semStr}|${mode}|${spec}`;
                            if (!allAvailabilities[specKey]) {
                                allAvailabilities[specKey] = { rok_akademicki: currentYear, semestr_numer: semStr, tryb_studiow: mode, specjalnosc: spec, approved: {}, proposed: null };
                            }
                        });
                    } else {
                        const key = `${currentYear}|${semStr}|${mode}|`;
                        if (!allAvailabilities[key]) {
                            allAvailabilities[key] = { rok_akademicki: currentYear, semestr_numer: semStr, tryb_studiow: mode, specjalnosc: null, approved: {}, proposed: null };
                        }
                      if (sem === 1 && mode === 'STAC') {
                        const idsiKey = `${currentYear}|1|STAC|IDSI`;
                        if (!allAvailabilities[idsiKey]) {
                          allAvailabilities[idsiKey] = { rok_akademicki: currentYear, semestr_numer: '1', tryb_studiow: 'STAC', specjalnosc: 'IDSI', approved: {}, proposed: null };
                        }
                      }
                    }
                });
            });

            const finalAvailabilities = Object.values(allAvailabilities);
            res.json({ all: finalAvailabilities });
        }
    } catch (err) {
        console.error('Błąd pobierania dostępności wykładowcy:', err);
        res.status(500).json({ error: 'Błąd serwera' });
    }
});

router.put('/wykladowca/:id/availability', async (req, res) => {
    const { id } = req.params;
    const { availability, rok_akademicki, semestr_numer, tryb_studiow, specjalnosc } = req.body;
    const idNum = parseInt(id, 10);
    if (isNaN(idNum)) {
        return res.status(400).json({ error: 'Nieprawidłowy ID wykładowcy' });
    }
    const scopeError = getAvailabilityScopeValidationError({ rok_akademicki, semestr_numer, tryb_studiow });
    if (scopeError) {
        return res.status(400).json({ error: scopeError });
    }
    const spec = normalizeAvailabilitySpecialization(specjalnosc);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Krok 1: Zatwierdź i zapisz dostępność w głównej tabeli
        await client.query(
            `INSERT INTO wykladowca_availability (wykladowca_id, rok_akademicki, semestr_numer, tryb_studiow, specjalnosc, availability)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (wykladowca_id, rok_akademicki, semestr_numer, tryb_studiow, specjalnosc) DO UPDATE
             SET availability = $6`,
            [idNum, rok_akademicki, semestr_numer, tryb_studiow, spec, JSON.stringify(availability || {})]
        );

        // Krok 2: Usuń propozycję, ponieważ została już rozpatrzona
        await client.query(
            'DELETE FROM wykladowca_availability_proposed WHERE wykladowca_id = $1 AND rok_akademicki = $2 AND semestr_numer = $3 AND tryb_studiow = $4 AND specjalnosc = $5',
            [idNum, rok_akademicki, semestr_numer, tryb_studiow, spec]
        );

        await client.query('COMMIT');
        res.status(200).json({ message: 'Dostępność zatwierdzona i zapisana pomyślnie.' });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Błąd zapisu dostępności wykładowcy:', err);
        res.status(500).json({ error: 'Błąd serwera' });
    } finally {
        client.release();
    }
});

router.post('/wykladowca/:id/propose-availability', async (req, res) => {
    const { id } = req.params;
    const { availability, rok_akademicki, semestr_numer, tryb_studiow, specjalnosc } = req.body;
    const idNum = parseInt(id, 10);
    if (isNaN(idNum)) {
        return res.status(400).json({ error: 'Nieprawidłowy ID wykładowcy' });
    }
    const scopeError = getAvailabilityScopeValidationError({ rok_akademicki, semestr_numer, tryb_studiow });
    if (scopeError) {
        return res.status(400).json({ error: scopeError });
    }
    const spec = normalizeAvailabilitySpecialization(specjalnosc);

    try {
        await pool.query(
            `INSERT INTO wykladowca_availability_proposed (wykladowca_id, rok_akademicki, semestr_numer, tryb_studiow, specjalnosc, availability, submitted_at)
             VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
             ON CONFLICT (wykladowca_id, rok_akademicki, semestr_numer, tryb_studiow, specjalnosc) DO UPDATE
             SET availability = $6, submitted_at = CURRENT_TIMESTAMP`,
            [idNum, rok_akademicki, semestr_numer, tryb_studiow, spec, JSON.stringify(availability || {})]
        );
        res.status(200).json({ message: 'Propozycja dostępności została zapisana.' });
    } catch (err) {
        console.error('Błąd zapisu propozycji dostępności wykładowcy:', err);
        res.status(500).json({ error: 'Błąd serwera' });
    }
});

router.get('/:id/export.ics', async (req, res) => {
  const planId = parseInt(req.params.id, 10);
  if (isNaN(planId)) {
    return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
  }
  const requestedPlanKey = typeof req.query.planKey === 'string' && req.query.planKey.trim()
    ? req.query.planKey.trim()
    : null;
  if (requestedPlanKey && requestedPlanKey.length > 200) {
    return res.status(400).json({ error: 'Nieprawidłowy klucz wariantu planu' });
  }

  try {
    const result = await pool.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1 LIMIT 1',
      [planId]
    );
    if (result.rows.length === 0 || !result.rows[0].zawartosc) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje.' });
    }
    const report = parseReportContent(result.rows[0].zawartosc);
    if (!report || !report.results) {
      return res.status(404).json({ error: 'Plan nie zawiera zapisanych wariantów.' });
    }
    if (requestedPlanKey && !Object.prototype.hasOwnProperty.call(report.results, requestedPlanKey)) {
      return res.status(404).json({ error: 'Nie znaleziono wybranego wariantu planu.' });
    }

    const variantKeys = requestedPlanKey ? [requestedPlanKey] : Object.keys(report.results);
    const entries = variantKeys.flatMap((planKey) => {
      const variant = report.results[planKey];
      const planEntries = Array.isArray(variant) ? variant : (Array.isArray(variant?.plan) ? variant.plan : []);
      return planEntries;
    });

    const ics = buildPlanIcs(entries, {
      calendarName: requestedPlanKey ? `Plan zajęć — ${requestedPlanKey}` : `Plan zajęć #${planId}`,
    });
    if (!ics) {
      return res.status(404).json({ error: 'Brak zajęć do wyeksportowania w formacie ICS.' });
    }

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=plan_${planId}.ics`);
    res.send(ics);
  } catch (err) {
    console.error('Błąd eksportu do ICS:', err);
    res.status(500).json({ error: 'Błąd eksportu do ICS' });
  }
});

router.get('/export/:id', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    if (isNaN(planId)) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
    }

    const result = await pool.query(
      `SELECT
         pz.plan_id,
         pz.sala_id,
         pz.zajecia_id,
         pz.day_of_week,
         pz.start_time AS time_day,
         pz.end_time AS end_time_day,
         pr.nazwa AS przedmiot,
         z.typ,
         gd.nazwa AS grupa_nazwa
       FROM plan_zajec pz
       JOIN zajecia z ON pz.zajecia_id = z.idzajecia
       JOIN przedmiot pr ON z.przedmiot_id = pr.idprzedmiotu
       LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
       LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
       WHERE pz.plan_id = $1
       ORDER BY pz.day_of_week, pz.start_time`,
      [planId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje' });
    }

    const planEntries = result.rows;

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Plan zajęć');

    const daysOrder = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek'];
    const dayMap = {
      'Poniedziałek': 'Poniedziałek',
      'Poniedzialek': 'Poniedziałek',
      'Wtorek': 'Wtorek',
      'Środa': 'Środa',
      'Sroda': 'Środa',
      'Czwartek': 'Czwartek',
      'Piątek': 'Piątek',
      'Piatek': 'Piątek'
    };

    const timetable = {};
    for (const entry of planEntries) {
      const day = dayMap[entry.day_of_week] || entry.day_of_week;
      const time = entry.time_day ? entry.time_day.slice(0, 5) : '';
      if (!day || !time) continue;
      if (!timetable[day]) timetable[day] = {};
      if (!timetable[day][time]) timetable[day][time] = [];
      timetable[day][time].push(entry);
    }

    const columns = [{ header: 'Godzina', key: 'time', width: 15 }];
    for (const day of daysOrder) {
      columns.push({ header: day, key: day, width: 35 });
    }
    worksheet.columns = columns;

    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4A90D9' }
    };
    headerRow.alignment = { horizontal: 'center', vertical: 'middle' };
    headerRow.height = 30;

    const allTimes = new Set();
    for (const day of Object.keys(timetable)) {
      for (const time of Object.keys(timetable[day])) {
        allTimes.add(time);
      }
    }
    const sortedTimes = Array.from(allTimes).sort();

    for (const time of sortedTimes) {
      const rowData = { time };
      for (const day of daysOrder) {
        const entries = timetable[day]?.[time] || [];
        if (entries.length > 0) {
          const content = entries.map(e => {
            let text = `${e.przedmiot || 'Zajęcia'}`;
            if (e.typ) text += ` (${e.typ})`;
            if (e.grupa_nazwa && e.grupa_nazwa !== 'Wszyscy') text += `\nGr. ${e.grupa_nazwa}`;
            if (e.sala_id) text += `\nSala: ${e.sala_id}`;
            return text;
          }).join('\n\n');
          rowData[day] = content;
        } else {
          rowData[day] = '';
        }
      }
      worksheet.addRow(rowData);
    }

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // pomiń nagłówek
      row.eachCell((cell) => {
        cell.alignment = {
          horizontal: 'left',
          vertical: 'top',
          wrapText: true
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCCCCCC' } },
          left: { style: 'thin', color: { argb: 'FFCCCCCC' } },
          bottom: { style: 'thin', color: { argb: 'FFCCCCCC' } },
          right: { style: 'thin', color: { argb: 'FFCCCCCC' } }
        };
      });
    });

    worksheet.eachRow((row) => {
      if (row.number === 1) return;
      let maxLines = 1;
      row.eachCell((cell) => {
        if (cell.value && typeof cell.value === 'string') {
          const lines = cell.value.split('\n').length;
          if (lines > maxLines) maxLines = lines;
        }
      });
      row.height = Math.max(20, maxLines * 18);
    });

    const buffer = await workbook.xlsx.writeBuffer();

    res.setHeader('Content-Disposition', `attachment; filename=plan_${planId}.xlsx`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);

  } catch (err) {
    console.error('Błąd eksportu do Excela:', err);
    res.status(500).json({ error: 'Błąd eksportu do Excela' });
  }
});

const fetchPlanExportRows = async (planId) => pool.query(
  `SELECT
     pz.plan_id,
     pz.zajecia_id,
     pz.day_of_week,
     pz.start_time,
     pz.end_time,
     pr.nazwa AS przedmiot,
     z.typ,
     COALESCE(NULLIF(TRIM(CONCAT_WS(' ', w.imie, w.nazwisko)), ''), '') AS wykladowca,
     s.nazwa AS sala,
     s.budynek,
     STRING_AGG(DISTINCT gd.nazwa, ', ') FILTER (WHERE gd.nazwa IS NOT NULL) AS grupa_nazwa
   FROM plan_zajec pz
   JOIN zajecia z ON pz.zajecia_id = z.idzajecia
   JOIN przedmiot pr ON z.przedmiot_id = pr.idprzedmiotu
   LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, pr.wykladowca_id) = w.idwykladowca
   LEFT JOIN sala s ON pz.sala_id = s.id_sala
   LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
   LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
   WHERE pz.plan_id = $1
   GROUP BY pz.plan_id, pz.zajecia_id, pz.day_of_week, pz.start_time, pz.end_time,
            pr.nazwa, z.typ, w.imie, w.nazwisko, s.nazwa, s.budynek
   ORDER BY pz.day_of_week, pz.start_time`,
  [planId]
);

router.get('/export/:id/csv', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
    }
    const result = await fetchPlanExportRows(planId);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje lub jest pusty' });
    }
    const csv = buildPlanCsv(result.rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=plan_${planId}.csv`);
    return res.send(csv);
  } catch (err) {
    console.error('Błąd eksportu planu do CSV:', err);
    return res.status(500).json({ error: 'Błąd eksportu planu do CSV' });
  }
});

router.get('/export/:id/ics', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
    }
    const result = await fetchPlanExportRows(planId);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje lub jest pusty' });
    }
    const ics = buildDatabasePlanIcs(result.rows, { calendarName: `Plan zajęć #${planId}` });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=plan_${planId}.ics`);
    return res.send(ics);
  } catch (err) {
    console.error('Błąd eksportu planu do ICS:', err);
    return res.status(500).json({ error: 'Błąd eksportu planu do ICS' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    if (isNaN(planId)) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
    }

    const result = await pool.query(
      `SELECT
         pz.plan_id,
         pz.sala_id,
         pz.zajecia_id,
         pz.day_of_week,
         pz.start_time AS time_day,
         pz.end_time AS end_time_day,
         pr.nazwa AS przedmiot,
         z.typ,
         gd.nazwa AS grupa_nazwa
       FROM plan_zajec pz
       JOIN zajecia z ON pz.zajecia_id = z.idzajecia
       JOIN przedmiot pr ON z.przedmiot_id = pr.idprzedmiotu
       LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
       LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
       WHERE pz.plan_id = $1
       ORDER BY pz.day_of_week, pz.start_time`,
      [planId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje' });
    }

    res.json({ plan: result.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd pobierania planu' });
  }
});
module.exports = router;
