const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const isValidDateOnly = (value) => {
  if (typeof value !== 'string' || !DATE_ONLY_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const isValidTime = (value) => typeof value === 'string' && TIME_PATTERN.test(value);

const parsePositiveInteger = (value) => {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

const normalizeAvailabilitySpecialization = (value) => String(value || '').trim();

const getAvailabilityScopeValidationError = ({
  rok_akademicki,
  semestr_numer,
  tryb_studiow,
} = {}) => {
  if (!rok_akademicki || !semestr_numer || !tryb_studiow) {
    return 'Pola "rok_akademicki", "semestr_numer" i "tryb_studiow" są wymagane.';
  }
  return null;
};

const hasAvailabilityUpdateFields = (item) => (
  Boolean(item)
  && item.wykladowca_id != null
  && item.slot_id != null
  && item.czy_dostepny != null
);

module.exports = {
  DATE_ONLY_PATTERN,
  TIME_PATTERN,
  isValidDateOnly,
  isValidTime,
  parsePositiveInteger,
  normalizeAvailabilitySpecialization,
  getAvailabilityScopeValidationError,
  hasAvailabilityUpdateFields,
};
