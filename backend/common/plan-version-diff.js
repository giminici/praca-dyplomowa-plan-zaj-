const PLAN_WEEKDAY_ORDER = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];

const dayAliases = {
  poniedziałek: 'Poniedziałek',
  poniedzialek: 'Poniedziałek',
  monday: 'Poniedziałek',
  wtorek: 'Wtorek',
  tuesday: 'Wtorek',
  środa: 'Środa',
  sroda: 'Środa',
  wednesday: 'Środa',
  czwartek: 'Czwartek',
  thursday: 'Czwartek',
  piątek: 'Piątek',
  piatek: 'Piątek',
  friday: 'Piątek',
  sobota: 'Sobota',
  saturday: 'Sobota',
  niedziela: 'Niedziela',
  sunday: 'Niedziela',
};

const normalizeDay = (value) => {
  const key = String(value || '').trim().toLocaleLowerCase('pl-PL');
  return dayAliases[key] || String(value || '').trim();
};

const toText = (value) => (value == null ? '' : String(value).trim());

const normalizeEntry = (entry = {}) => {
  const day = normalizeDay(entry.day ?? entry.day_of_week ?? entry.dzien ?? entry.dzien_tygodnia);
  const time = toText(entry.time ?? entry.time_day ?? entry.godzina);
  const start = toText(entry.start ?? entry.startTime ?? entry.start_time?.slice?.(0, 5)) || time.split('-')[0]?.trim() || '';
  const end = toText(entry.end ?? entry.endTime ?? entry.end_time?.slice?.(0, 5)) || time.split('-')[1]?.trim() || '';
  const room = toText(entry.room ?? entry.sala ?? entry.room_name ?? entry.sala_nazwa ?? (entry.sala_id != null ? `Sala ${entry.sala_id}` : ''));
  return {
    key: entry.planEntryId ?? entry.id_plan_zajec ?? entry.id ?? null,
    courseId: entry.sourceId ?? entry.courseId ?? entry.zajecia_id ?? entry.idzajecia ?? null,
    name: toText(entry.name ?? entry.przedmiot ?? entry.subject),
    type: toText(entry.type ?? entry.typ),
    day,
    time: time || (start || end ? `${start} - ${end}` : ''),
    start,
    end,
    room,
    group: toText(Array.isArray(entry.group ?? entry.grupa ?? entry.grupa_nazwa)
      ? (entry.group ?? entry.grupa ?? entry.grupa_nazwa).filter(Boolean).join(', ')
      : (entry.group ?? entry.grupa ?? entry.grupa_nazwa)),
    lecturer: toText(entry.lecturer ?? entry.prowadzacy ?? entry.wykladowca ?? entry.lecturerName),
  };
};

const buildEntryKeys = (entries) => {
  const occurrence = new Map();
  return entries.map((entry, index) => {
    const base = entry.key != null
      ? `entry:${entry.key}`
      : `composite:${entry.courseId ?? ''}|${entry.day}|${entry.start}|${entry.type}|${entry.group}`;
    const count = (occurrence.get(base) || 0) + 1;
    occurrence.set(base, count);
    return count === 1 ? base : `${base}#${count}:${index}`;
  });
};

const COMPARED_FIELDS = ['name', 'type', 'day', 'time', 'room', 'group', 'lecturer'];

const comparePlanEntries = (leftEntries = [], rightEntries = []) => {
  const left = (Array.isArray(leftEntries) ? leftEntries : []).map(normalizeEntry);
  const right = (Array.isArray(rightEntries) ? rightEntries : []).map(normalizeEntry);
  const leftKeys = buildEntryKeys(left);
  const rightKeys = buildEntryKeys(right);
  const leftMap = new Map(left.map((entry, index) => [leftKeys[index], entry]));
  const rightMap = new Map(right.map((entry, index) => [rightKeys[index], entry]));

  const added = [];
  const removed = [];
  const changed = [];
  let unchanged = 0;

  right.forEach((entry, index) => {
    const key = rightKeys[index];
    if (!leftMap.has(key)) {
      added.push(entry);
      return;
    }
    const before = leftMap.get(key);
    const changes = COMPARED_FIELDS
      .filter((field) => before[field] !== entry[field])
      .map((field) => ({ field, before: before[field], after: entry[field] }));
    if (changes.length === 0) {
      unchanged += 1;
      return;
    }
    const moved = changes.some((change) => change.field === 'day' || change.field === 'time');
    changed.push({ key, before, after: entry, moved, changes });
  });

  left.forEach((entry, index) => {
    const key = leftKeys[index];
    if (!rightMap.has(key)) removed.push(entry);
  });

  return {
    summary: {
      leftCount: left.length,
      rightCount: right.length,
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      moved: changed.filter((item) => item.moved).length,
      unchanged,
    },
    added,
    removed,
    changed,
  };
};

const parseSnapshot = (snapshot) => {
  if (snapshot && typeof snapshot === 'object') return snapshot;
  if (typeof snapshot !== 'string') return null;
  try {
    return JSON.parse(snapshot);
  } catch {
    return null;
  }
};

const getVariantEntries = (snapshot, planKey) => {
  const report = parseSnapshot(snapshot);
  if (!report || !report.results) return null;
  if (planKey) {
    const variant = report.results[planKey];
    if (!variant) return null;
    return Array.isArray(variant) ? variant : (Array.isArray(variant.plan) ? variant.plan : []);
  }
  const keys = Object.keys(report.results);
  if (keys.length === 0) return null;
  return keys.flatMap((key) => {
    const variant = report.results[key];
    return Array.isArray(variant) ? variant : (Array.isArray(variant.plan) ? variant.plan : []);
  });
};

const getVariantKeys = (snapshot) => {
  const report = parseSnapshot(snapshot);
  return report && report.results && typeof report.results === 'object'
    ? Object.keys(report.results)
    : [];
};

module.exports = {
  PLAN_WEEKDAY_ORDER,
  comparePlanEntries,
  getVariantEntries,
  getVariantKeys,
};
