const normalizePlanSpecialization = (value) => {
  const aliases = {
    asisk: 'CTS',
    pbdiou: 'IOSI',
    m3d: 'ISP',
    informatyka: 'INF',
  };
  return String(value || '').trim().split('+').map((part) => {
    const normalized = part.trim();
    return aliases[normalized.toLocaleLowerCase('pl-PL')] || normalized.toUpperCase();
  }).sort().join('+');
};

const matchesManualPlanSpecialization = (courseSpecialization, selectedSpecialization, semester) => {
  const courseSpec = normalizePlanSpecialization(courseSpecialization);
  const selectedSpec = normalizePlanSpecialization(selectedSpecialization);

  if (semester === '1' && ['INF', 'IDSI'].includes(selectedSpec)) {
    if (!courseSpec) return true;
    const courseParts = courseSpec.split('+');
    const otherDirection = selectedSpec === 'INF' ? 'IDSI' : 'INF';
    return courseParts.includes(selectedSpec) && !courseParts.includes(otherDirection);
  }

  if (!selectedSpec || !courseSpec) return true;

  const selectedParts = new Set(selectedSpec.split('+'));
  return courseSpec.split('+').some((part) => selectedParts.has(part));
};

const isSemesterOneCommonCourse = (semester, specialization) => (
  String(semester || '').trim() === '1' && !normalizePlanSpecialization(specialization)
);

const isSemesterOneCommonLecture = (semester, specialization, type) => {
  if (!isSemesterOneCommonCourse(semester, specialization)) return false;
  return isLectureType(type);
};

const isLectureType = (type) => {
  const normalizedType = String(type || '')
    .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLocaleLowerCase('pl-PL');
  return normalizedType === 'wyklad' || normalizedType === 'lecture';
};

const normalizeCourseType = (type) => String(type || '')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLocaleLowerCase('pl-PL');

const isLaboratoryType = (type) => {
  return /\b(laborator\w*|lab)\b/.test(normalizeCourseType(type));
};

const getSharedPlanSpecializations = (semester, specialization, type) => {
  if (String(semester || '').trim() === '1' && isSemesterOneCommonLecture(semester, specialization, type)) {
    return ['INF', 'IDSI'];
  }

  const normalizedSemester = String(semester || '').trim();
  if (!['5', '6', '8'].includes(normalizedSemester)) return [];
  const normalizedSpecialization = normalizePlanSpecialization(specialization);
  if (normalizedSpecialization === 'CTS+IOSI+ISP') {
    return ['CTS', 'IOSI', 'ISP'];
  }

  if (normalizedSpecialization === 'CTS+ISP'
    && (isLectureType(type) || isLaboratoryType(type))) {
    return ['CTS', 'ISP'];
  }

  return [];
};

const getSemesterOneCounterpartSpecialization = (semester, specialization) => {
  if (String(semester || '').trim() !== '1') return '';
  const selected = normalizePlanSpecialization(specialization);
  if (selected === 'INF') return 'IDSI';
  if (selected === 'IDSI') return 'INF';
  return '';
};

module.exports = {
  normalizePlanSpecialization,
  matchesManualPlanSpecialization,
  isSemesterOneCommonCourse,
  isSemesterOneCommonLecture,
  getSharedPlanSpecializations,
  getSemesterOneCounterpartSpecialization,
};
