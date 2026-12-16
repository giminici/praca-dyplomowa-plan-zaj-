const { getSemesterNumbers } = require('./utils');
const { normalizePlanSpecialization } = require('./manual-plan-specialization');

const normalizeStudyMode = (value) => {
  const mode = String(value || '').trim().toUpperCase();
  if (mode === 'NST' || mode === 'NSTAC') return 'NSTAC';
  if (mode === 'ST' || mode === 'STAC') return 'STAC';
  return '';
};

const parsePlanKey = (planKey) => {
  const [semester = '', second = '', third = ''] = String(planKey || '').split('|');
  const secondMode = normalizeStudyMode(second);
  const thirdMode = normalizeStudyMode(third);
  const studyMode = secondMode || thirdMode;
  return {
    semesters: getSemesterNumbers(semester),
    specialization: secondMode ? third : second,
    studyMode,
  };
};

const parseReport = (value) => {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const parseReviewRows = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

// Zbiór wariantów zatwierdzonych przez dyrektora. Publiczne widoki
// (student, wykładowca, gość) pokazują wyłącznie te warianty albo warianty
// jawnie opublikowane przez administratora.
const getApprovedSelectionKeys = (planRows) => {
  const approved = new Set();
  (Array.isArray(planRows) ? planRows : []).forEach((row) => {
    parseReviewRows(row?.reviews).forEach((review) => {
      const status = String(review?.status || '').trim().toLowerCase();
      const planKey = String(review?.planKey || '').trim();
      if (status !== 'approved' || !planKey) return;
      approved.add(`${row.id_plan}|${planKey}`);
    });
  });
  return approved;
};

// Warianty czekające na decyzję lub cofnięte do poprawy nie mogą być
// pokazywane publicznie, nawet jeśli wcześniej zostały opublikowane.
const getBlockedSelectionKeys = (planRows) => {
  const blocked = new Set();
  (Array.isArray(planRows) ? planRows : []).forEach((row) => {
    parseReviewRows(row?.reviews).forEach((review) => {
      const status = String(review?.status || '').trim().toLowerCase();
      const planKey = String(review?.planKey || '').trim();
      if (!['pending_review', 'revision_requested'].includes(status) || !planKey) return;
      blocked.add(`${row.id_plan}|${planKey}`);
    });
  });
  return blocked;
};

const getCurrentPlanSelections = (planRows, semesterFilter = 'all', options = {}) => {
  const approvedSelections = options?.approvedSelections instanceof Set
    ? options.approvedSelections
    : null;
  const blockedSelections = options?.blockedSelections instanceof Set
    ? options.blockedSelections
    : null;
  const isApprovedSelection = (planId, planKey) => (
    !approvedSelections || approvedSelections.has(`${planId}|${planKey}`)
  );
  const rows = [...(Array.isArray(planRows) ? planRows : [])]
    .map((row) => ({ ...row, report: parseReport(row.zawartosc) }))
    .filter((row) => row.id_plan != null && row.report?.results && typeof row.report.results === 'object')
    .sort((left, right) => (
      new Date(right.data_utworzenia || 0) - new Date(left.data_utworzenia || 0)
      || Number(right.id_plan) - Number(left.id_plan)
    ));
  const latestGeneratedByVariant = new Map();
  const latestManualByVariant = new Map();
  const publishedByVariant = new Map();

  rows.forEach((row) => {
    const manual = row.report.metadata?.manual === true || row.report.metadata?.manual === 'true';
    const publishedSelections = Array.isArray(row.report.metadata?.publishedSelections)
      ? row.report.metadata.publishedSelections
      : [];
    publishedSelections.forEach((published) => {
      const publishedPlanId = Number(published.planId);
      const publishedPlanKey = String(published.planKey || '');
      const publishedSemester = String(published.semester || '');
      const publishedMode = normalizeStudyMode(published.studyMode);
      if (!Number.isInteger(publishedPlanId) || !publishedPlanKey || !publishedSemester || !publishedMode) return;
      if (!row.report.results[publishedPlanKey]) return;
      if (blockedSelections?.has(`${publishedPlanId}|${publishedPlanKey}`)) return;
      if (semesterFilter !== 'all' && publishedSemester !== String(semesterFilter)) return;
      const variantKey = `${publishedSemester}|${publishedMode}|${normalizePlanSpecialization(published.specialization)}`;
      if (!publishedByVariant.has(variantKey)) {
        publishedByVariant.set(variantKey, {
          planId: publishedPlanId,
          planKey: publishedPlanKey,
          semester: publishedSemester,
          studyMode: publishedMode,
        });
      }
    });
    Object.keys(row.report.results).forEach((planKey) => {
      const parsed = parsePlanKey(planKey);
      if (!parsed.studyMode) return;
      parsed.semesters.forEach((semester) => {
        if (semesterFilter !== 'all' && semester !== String(semesterFilter)) return;
        const semesterMode = `${semester}|${parsed.studyMode}`;
        const selection = {
          planId: row.id_plan,
          planKey,
          report: row.report,
          semester,
          studyMode: parsed.studyMode,
          createdAt: row.data_utworzenia,
        };
        if (!isApprovedSelection(row.id_plan, planKey)) return;
        if (manual) {
          const variantKey = `${semesterMode}|${normalizePlanSpecialization(parsed.specialization)}`;
          if (!latestManualByVariant.has(variantKey)) latestManualByVariant.set(variantKey, selection);
        } else {
          const variantKey = `${semesterMode}|${normalizePlanSpecialization(parsed.specialization)}`;
          if (!latestGeneratedByVariant.has(variantKey)) latestGeneratedByVariant.set(variantKey, selection);
        }
      });
    });
  });

  const manualSpecializationsBySemesterMode = new Map();
  latestManualByVariant.forEach((selection, variantKey) => {
    const semesterMode = `${selection.semester}|${selection.studyMode}`;
    const specializations = manualSpecializationsBySemesterMode.get(semesterMode) || new Set();
    specializations.add(variantKey.slice(`${semesterMode}|`.length));
    manualSpecializationsBySemesterMode.set(semesterMode, specializations);
  });
  const publishedSpecializationsBySemesterMode = new Map();
  publishedByVariant.forEach((selection, variantKey) => {
    const semesterMode = `${selection.semester}|${selection.studyMode}`;
    const specializations = publishedSpecializationsBySemesterMode.get(semesterMode) || new Set();
    specializations.add(variantKey.slice(`${semesterMode}|`.length));
    publishedSpecializationsBySemesterMode.set(semesterMode, specializations);
  });
  const specializationsOverlap = (left, right) => {
    if (!left || !right) return true;
    const rightParts = new Set(right.split('+'));
    return left.split('+').some((part) => rightParts.has(part));
  };

  const selected = new Map();
  rows.forEach((row) => {
    Object.keys(row.report.results).forEach((planKey) => {
      const parsed = parsePlanKey(planKey);
      if (!parsed.studyMode) return;
      parsed.semesters.forEach((semester) => {
        if (semesterFilter !== 'all' && semester !== String(semesterFilter)) return;
        const manualKey = `${semester}|${parsed.studyMode}|${normalizePlanSpecialization(parsed.specialization)}`;
        const publishedSelection = publishedByVariant.get(manualKey);
        const manualSelection = latestManualByVariant.get(manualKey);
        const generatedSelection = latestGeneratedByVariant.get(manualKey);
        const isCurrentPublished = publishedSelection?.planId === Number(row.id_plan)
          && publishedSelection.planKey === planKey;
        const publishedSpecializations = publishedSpecializationsBySemesterMode.get(`${semester}|${parsed.studyMode}`) || new Set();
        const isOverriddenByPublished = [...publishedSpecializations]
          .some((specialization) => specializationsOverlap(specialization, normalizePlanSpecialization(parsed.specialization)));
        const isCurrentManual = manualSelection?.planId === row.id_plan && manualSelection.planKey === planKey;
        const manualSpecializations = manualSpecializationsBySemesterMode.get(`${semester}|${parsed.studyMode}`) || new Set();
        const isOverriddenByManual = [...manualSpecializations]
          .some((specialization) => specializationsOverlap(specialization, normalizePlanSpecialization(parsed.specialization)));
        const isCurrentGenerated = generatedSelection?.planId === row.id_plan
          && generatedSelection.planKey === planKey
          && !isOverriddenByManual
          && !isOverriddenByPublished;
        if (isCurrentPublished || (isCurrentManual && !isOverriddenByPublished) || isCurrentGenerated) {
          selected.set(`${row.id_plan}|${planKey}`, {
            planId: row.id_plan,
            planKey,
            report: row.report,
            semester,
            studyMode: parsed.studyMode,
            createdAt: row.data_utworzenia,
          });
        }
      });
    });
  });

  return [...selected.values()];
};

module.exports = {
  getApprovedSelectionKeys,
  getBlockedSelectionKeys,
  getCurrentPlanSelections,
  parsePlanKey,
};
