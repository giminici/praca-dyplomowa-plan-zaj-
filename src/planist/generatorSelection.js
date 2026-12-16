const normalizeSpecializationParts = (value) => String(value || '')
  .trim()
  .replace(/\s+/g, '')
  .split('+')
  .filter(Boolean)
  .map((part) => part.toLocaleUpperCase('pl-PL'));

export const courseMatchesSemesterOption = (courseSpecialization, optionSpecialization) => {
  const courseParts = normalizeSpecializationParts(courseSpecialization);
  const optionParts = normalizeSpecializationParts(optionSpecialization);

  if (optionParts.length === 0) return courseParts.length === 0;
  if (courseParts.length === 0) return false;

  const optionPartSet = new Set(optionParts);
  return courseParts.every((part) => optionPartSet.has(part));
};
