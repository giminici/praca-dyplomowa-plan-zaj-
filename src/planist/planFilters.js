const SPECIALIZATION_ALIASES = {
  ASiSK: 'CTS',
  PBDiOU: 'IOSI',
  M3D: 'ISP',
  'ASiSK+M3D': 'CTS+ISP',
  'ASiSK+PBDiOU': 'CTS+IOSI',
  'ASiSK+PBDiOU+M3D': 'CTS+IOSI+ISP',
  Informatyka: 'INF',
  INF: 'INF',
  IDSI: 'IDSI',
  CTS: 'CTS',
  IOSI: 'IOSI',
  ISP: 'ISP',
};

const SPECIALIZATION_ALIASES_BY_NORMALIZED_KEY = new Map(
  Object.entries(SPECIALIZATION_ALIASES)
    .map(([alias, specialization]) => [alias.toLocaleLowerCase('pl-PL'), specialization]),
);

export const normalizeSpecializationValue = (value) => {
  const raw = String(value ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/\+\s*/g, '+')
    .replace(/^\+|\+$/g, '');

  if (!raw) return '';

  const normalizedParts = raw
    .split('+')
    .filter(Boolean)
    .map((part) => SPECIALIZATION_ALIASES_BY_NORMALIZED_KEY.get(part.toLocaleLowerCase('pl-PL')) || part);

  return [...new Set(normalizedParts)].join('+');
};

export const isGeneralSpecialization = (value) => {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
  return normalized === '' || normalized === 'ogólne' || normalized === 'ogolne';
};

export const normalizeStudyMode = (value) => {
  const mode = String(value ?? '').trim().toUpperCase();
  if (mode === 'NST' || mode === 'NSTAC') return 'NSTAC';
  if (mode === 'ST' || mode === 'STAC') return 'STAC';
  return 'all';
};

export const parsePlanVariantKey = (key) => {
  const [semester = '', second = '', third = ''] = String(key ?? '').split('|');
  const secondMode = normalizeStudyMode(second);
  const thirdMode = normalizeStudyMode(third);

  if (secondMode !== 'all') {
    return {
      semester,
      specialization: normalizeSpecializationValue(third),
      studyMode: secondMode,
    };
  }

  return {
    semester,
    specialization: normalizeSpecializationValue(second),
    studyMode: thirdMode === 'all' ? '' : thirdMode,
  };
};

export const hasInfAndIdsiVariantPair = (planKeys) => {
  const directionsBySemesterAndMode = new Map();

  (Array.isArray(planKeys) ? planKeys : []).forEach((key) => {
    const { semester, specialization, studyMode } = parsePlanVariantKey(key);
    const direction = normalizeSpecializationValue(specialization);
    if (!['INF', 'IDSI'].includes(direction)) return;

    const groupKey = `${semester}|${studyMode}`;
    if (!directionsBySemesterAndMode.has(groupKey)) {
      directionsBySemesterAndMode.set(groupKey, new Set());
    }
    directionsBySemesterAndMode.get(groupKey).add(direction);
  });

  return [...directionsBySemesterAndMode.values()]
    .some((directions) => directions.has('INF') && directions.has('IDSI'));
};

export const resolvePlanStudyMode = (planData, preferredPlanKey = '') => {
  if (!planData || typeof planData !== 'object') return 'STAC';

  const variantKeys = preferredPlanKey
    ? [preferredPlanKey]
    : Object.keys(planData.results || planData.plan || planData.plans || planData);
  const variantMode = variantKeys
    .map((key) => parsePlanVariantKey(key).studyMode)
    .find(Boolean);
  if (variantMode) return variantMode;

  const metadataMode = planData.metadata?.study_mode || planData.metadata?.studyMode;
  const directCandidates = [
    planData.studyMode,
    planData.mode,
    metadataMode,
    planData.plan?.studyMode,
    planData.plan?.mode,
    planData.results?.studyMode,
    planData.results?.mode,
    planData.plans?.studyMode,
    planData.plans?.mode,
  ];
  const directMode = directCandidates
    .map((value) => normalizeStudyMode(value))
    .find((value) => value !== 'all');

  return directMode || 'STAC';
};

export const resolvePlanSemester = (planData, preferredPlanKey = '') => {
  if (!planData || typeof planData !== 'object') return null;

  const preferredVariant = preferredPlanKey ? parsePlanVariantKey(preferredPlanKey) : null;
  if (preferredVariant?.semester) return preferredVariant.semester;

  const metadataSemesters = Array.isArray(planData.metadata?.selected_semesters)
    ? planData.metadata.selected_semesters
    : Array.isArray(planData.selected_semesters)
      ? planData.selected_semesters
      : [];
  const metadataSemester = metadataSemesters
    .map((value) => String(value || '').trim())
    .find(Boolean);
  const directCandidates = [
    planData.semester,
    planData.semesterFilter,
    planData.initialSemester,
    metadataSemester,
    planData.metadata?.semester,
    planData.metadata?.semesterFilter,
    planData.plan?.semester,
    planData.plan?.semesterFilter,
    planData.results?.semester,
    planData.results?.semesterFilter,
    planData.plans?.semester,
    planData.plans?.semesterFilter,
  ];
  for (const candidate of directCandidates) {
    if (candidate == null || candidate === '' || candidate === 'all') continue;
    const [semester] = String(candidate).trim().split('|');
    if (semester) return semester;
  }

  const variantKeys = Object.keys(planData.results || planData.plan || planData.plans || planData);
  return variantKeys
    .map((key) => parsePlanVariantKey(key).semester)
    .find(Boolean) || null;
};

export const resolveStudyModeForSemester = (planKeys, semester, preferredMode) => {
  const selectedSemesters = getPlannerSemesters(semester);
  const availableModes = new Set(
    planKeys
      .map(parsePlanVariantKey)
      .filter((variant) => getPlannerSemesters(variant.semester).some((value) => selectedSemesters.includes(value)))
      .map((variant) => variant.studyMode)
      .filter(Boolean)
  );
  const normalizedPreferredMode = normalizeStudyMode(preferredMode);

  if (availableModes.size === 0 || availableModes.has(normalizedPreferredMode)) {
    return normalizedPreferredMode === 'all' ? 'STAC' : normalizedPreferredMode;
  }

  return [...availableModes][0];
};

export const getPlannerSemesters = (value) => {
  const rawSemesters = Array.isArray(value)
    ? value.map((item) => String(item ?? '').trim()).filter(Boolean)
    : String(value ?? '')
        .split(/[|,/\s]+/)
        .map((item) => item.trim())
        .filter(Boolean);

  return [...new Set(rawSemesters.filter(Boolean))];
};

export const planVariantMatchesSelectedSpecialization = (value, selectedFilter) => {
  if (selectedFilter === 'all' || selectedFilter === 'Wszystkie') {
    return true;
  }

  if (selectedFilter === 'Ogólne') {
    return true;
  }

  const selectedSpecValue = normalizeSpecializationValue(selectedFilter);
  const planSpecValue = normalizeSpecializationValue(value);

  if (isGeneralSpecialization(planSpecValue)) {
    return true;
  }

  const filterParts = new Set(selectedSpecValue.split('+').filter(Boolean));
  const planParts = new Set(planSpecValue.split('+').filter(Boolean));

  if (filterParts.size === 0 || planParts.size === 0) {
    return false;
  }

  const selectedParts = [...filterParts];
  const planPartList = [...planParts];

  if (selectedParts.length === 1) {
    return planPartList.includes(selectedParts[0]);
  }

  return selectedParts.every((part) => planPartList.includes(part));
};

export const planVariantMatchesSelectedDirection = (value, selectedDirection) => {
  const planDirection = normalizeSpecializationValue(value);
  const selectedDirectionValue = normalizeSpecializationValue(selectedDirection);
  return Boolean(planDirection) && planDirection === selectedDirectionValue;
};

export const courseMatchesSelectedSpecialization = (value, selectedFilter) => {
  if (selectedFilter === 'all' || selectedFilter === 'Wszystkie') {
    return true;
  }

  const selectedSpecValue = normalizeSpecializationValue(selectedFilter);
  const itemSpecValue = normalizeSpecializationValue(value);

  if (selectedFilter === 'Ogólne') {
    return isGeneralSpecialization(itemSpecValue);
  }

  if (isGeneralSpecialization(itemSpecValue)) {
    return true;
  }

  const filterParts = new Set(selectedSpecValue.split('+').filter(Boolean));
  const itemParts = new Set(itemSpecValue.split('+').filter(Boolean));

  if (filterParts.size === 0 || itemParts.size === 0) {
    return false;
  }

  const selectedParts = [...filterParts];
  const itemPartList = [...itemParts];

  if (selectedParts.length === 1) {
    return itemPartList.includes(selectedParts[0]);
  }

  return selectedParts.every((part) => itemPartList.includes(part));
};

export const resolveSemesterFilterValue = (value, options) => {
  if (!value || value === 'all' || value === 'Wszystkie') return 'all';

  const normalizedValue = String(value).trim();
  const normalizedOptions = options.map((option) => String(option).trim());

  if (normalizedOptions.includes(normalizedValue)) return normalizedValue;

  if (normalizedValue.includes('|')) {
    const [semesterPart = ''] = normalizedValue.split('|');
    const semesterOnlyValue = semesterPart.trim();

    if (semesterOnlyValue && normalizedOptions.includes(semesterOnlyValue)) {
      return semesterOnlyValue;
    }

    const exactSemesterMatch = normalizedOptions.find((option) => {
      const [optionSemester = ''] = String(option).split('|');
      return optionSemester === semesterOnlyValue;
    });

    if (exactSemesterMatch) {
      return exactSemesterMatch;
    }

    const prefixedMatch = normalizedOptions.find((option) => String(option).startsWith(`${semesterOnlyValue}|`));
    if (prefixedMatch) return prefixedMatch;
  }

  if (/^\d+$/.test(normalizedValue)) {
    const fallbackMatch = normalizedOptions.find((option) => String(option).split('|')[0] === normalizedValue);
    if (fallbackMatch) return fallbackMatch;
  }

  if (normalizedOptions.length > 0) {
    const firstNonAll = normalizedOptions.find((option) => option !== 'all');
    return firstNonAll || 'all';
  }

  return 'all';
};
