import {
  getPlannerSemesters,
  normalizeSpecializationValue,
  normalizeStudyMode,
  parsePlanVariantKey,
} from '../planist/planFilters.js';

export const scheduleDirections = [
  { value: 'INF', label: 'Informatyka' },
  { value: 'IDSI', label: 'Inżynieria danych i sztuczna inteligencja' },
];

export const getScheduleSemesters = (planKeys, studyMode, direction) => {
  const semesters = new Set();
  (Array.isArray(planKeys) ? planKeys : []).forEach((planKey) => {
    const variant = parsePlanVariantKey(planKey);
    if (normalizeStudyMode(variant.studyMode) !== studyMode) return;
    getPlannerSemesters(variant.semester).forEach((semester) => {
      if (semester === '1' && normalizeSpecializationValue(variant.specialization) !== direction) return;
      semesters.add(semester);
    });
  });
  return [...semesters].sort((left, right) => Number(left) - Number(right));
};

export const scheduleMatchesSelection = (planKey, selection) => {
  if (!selection) return false;
  const variant = parsePlanVariantKey(planKey);
  if (!getPlannerSemesters(variant.semester).includes(selection.semester)) return false;
  if (normalizeStudyMode(variant.studyMode) !== selection.studyMode) return false;
  return selection.semester !== '1'
    || normalizeSpecializationValue(variant.specialization) === selection.direction;
};
