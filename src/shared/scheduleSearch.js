const suggestionTypes = [
  { key: 'lecturer', label: 'Wykładowca', getValue: (entry) => entry?.lecturer },
  { key: 'room', label: 'Sala', getValue: (entry) => entry?.room || (entry?.sala_id ? `Sala ${entry.sala_id}` : '') },
  { key: 'course', label: 'Zajęcia', getValue: (entry) => entry?.name || entry?.przedmiot },
];

export function getScheduleSearchSuggestions(entries) {
  const suggestions = new Map();
  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    suggestionTypes.forEach(({ key, label, getValue }) => {
      const value = getValue(entry);
      if (typeof value !== 'string' || !value.trim()) return;
      const normalizedValue = value.trim();
      const suggestionKey = `${key}|${normalizedValue.toLocaleLowerCase('pl-PL')}`;
      if (!suggestions.has(suggestionKey)) {
        suggestions.set(suggestionKey, { type: label, value: normalizedValue });
      }
    });
  });

  const typeOrder = new Map(suggestionTypes.map(({ label }, index) => [label, index]));
  return [...suggestions.values()].sort((left, right) => (
    typeOrder.get(left.type) - typeOrder.get(right.type)
    || left.value.localeCompare(right.value, 'pl')
  ));
}

export function scheduleEntryMatchesSearch(entry, query) {
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase('pl-PL');
  if (!normalizedQuery) return true;

  const group = Array.isArray(entry?.group)
    ? entry.group.join(' ')
    : entry?.group || entry?.grupa || entry?.grupa_nazwa;
  const searchableText = [
    entry?.name || entry?.przedmiot,
    entry?.lecturer,
    entry?.room || (entry?.sala_id ? `Sala ${entry.sala_id}` : ''),
    entry?.type || entry?.typ,
    group,
  ].filter(Boolean).join(' ').toLocaleLowerCase('pl-PL');

  return searchableText.includes(normalizedQuery);
}
