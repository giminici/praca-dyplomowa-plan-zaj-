const splitValues = (value) => (
  (Array.isArray(value) ? value : [value])
    .flatMap((item) => String(item || '').split(/\s*[,+/;&]\s*/))
    .map((item) => item.trim())
    .filter(Boolean)
);

const normalizeLabel = (value) => String(value || '')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .trim()
  .toLocaleLowerCase('pl-PL');

const getLecturerId = (entry) => entry.lecturerId ?? entry.wykladowca_id ?? entry.lecturer_id;
const getLecturerName = (entry, lecturerById) => {
  const lecturerId = getLecturerId(entry);
  const option = lecturerId == null ? null : lecturerById.get(String(lecturerId));
  const name = entry.lecturer || entry.wykladowca
    || option?.label
    || [option?.imie, option?.nazwisko].filter(Boolean).join(' ');
  return String(name || '').trim();
};

export const resolvePlanEntryLecturerId = (entry, lecturerOptions = []) => {
  const lecturerId = getLecturerId(entry) ?? entry.idwykladowca;
  if (lecturerId != null && String(lecturerId).trim() !== '') return lecturerId;

  const name = normalizeLabel(entry?.lecturer ?? entry?.wykladowca ?? entry?.lecturerName);
  if (!name) return null;

  const lecturer = lecturerOptions.find((option) => (
    [option.label, `${option.imie || ''} ${option.nazwisko || ''}`]
      .some((value) => normalizeLabel(value) === name)
  ));
  return lecturer?.value ?? null;
};

const getLecturerValue = (entry, lecturerById) => {
  const lecturerId = getLecturerId(entry);
  if (lecturerId != null) return `lecturer:${lecturerId}`;
  const name = getLecturerName(entry, lecturerById);
  return name ? `lecturer-name:${normalizeLabel(name)}` : '';
};

const getRoomId = (entry) => entry.roomId ?? entry.sala_id ?? entry.room_id;
const getRoomName = (entry) => String(entry.room ?? entry.sala ?? '').trim();
const getRoomValue = (entry) => {
  const roomId = getRoomId(entry);
  if (roomId != null) return `room:${roomId}`;
  const name = getRoomName(entry);
  return name ? `room-name:${normalizeLabel(name)}` : '';
};

export const getPlanViewFilterOptions = (entries, lecturerOptions = []) => {
  const groups = new Set();
  const lecturers = new Map();
  const rooms = new Map();
  const lecturerById = new Map(lecturerOptions.map((option) => [String(option.value), option]));

  entries.forEach((entry) => {
    splitValues(entry.group ?? entry.grupa ?? entry.group_id ?? entry.grupa_id)
      .forEach((group) => groups.add(group));

    const lecturerValue = getLecturerValue(entry, lecturerById);
    if (lecturerValue) {
      const name = getLecturerName(entry, lecturerById);
      lecturers.set(lecturerValue, name || `Prowadzący ${getLecturerId(entry)}`);
    }

    const roomValue = getRoomValue(entry);
    if (roomValue) {
      const roomId = getRoomId(entry);
      const name = getRoomName(entry);
      rooms.set(roomValue, name || `Sala ${roomId}`);
    }
  });

  const sortedOptions = (options) => [...options.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((left, right) => left.label.localeCompare(right.label, 'pl-PL'));

  return {
    groups: ['all', ...[...groups].sort((left, right) => left.localeCompare(right, 'pl-PL'))],
    lecturers: [
      { value: 'all', label: 'Wszyscy prowadzący' },
      ...sortedOptions(lecturers),
    ],
    rooms: [
      { value: 'all', label: 'Wszystkie sale' },
      ...sortedOptions(rooms),
    ],
  };
};

export const filterPlanViewEntries = (
  entries,
  { group = 'all', lecturer = 'all', room = 'all' } = {},
  lecturerOptions = []
) => {
  const lecturerById = new Map(lecturerOptions.map((option) => [String(option.value), option]));
  return entries.filter((entry) => {
    const entryGroups = splitValues(entry.group ?? entry.grupa ?? entry.group_id ?? entry.grupa_id);
    if (group !== 'all' && !entryGroups.includes(String(group))) return false;
    if (lecturer !== 'all' && getLecturerValue(entry, lecturerById) !== lecturer) return false;
    if (room !== 'all' && getRoomValue(entry) !== room) return false;
    return true;
  });
};
