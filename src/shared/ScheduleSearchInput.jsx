import { useMemo } from 'react';
import { getScheduleSearchSuggestions } from './scheduleSearch.js';

function ScheduleSearchInput({
  entries,
  value,
  onChange,
  id,
  ariaLabel = 'Wyszukaj zajęcia, wykładowcę lub salę',
  placeholder = 'Wyszukaj zajęcia, wykładowcę lub salę...',
  style,
}) {
  const suggestions = useMemo(() => getScheduleSearchSuggestions(entries), [entries]);
  const datalistId = `${id}-suggestions`;

  return (
    <>
      <input
        id={id}
        type="search"
        className="schedule-search-input"
        aria-label={ariaLabel}
        list={datalistId}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        style={style}
      />
      <datalist id={datalistId}>
        {suggestions.map(({ type, value: suggestion }) => (
          <option key={`${type}|${suggestion}`} value={suggestion} label={`${type}: ${suggestion}`} />
        ))}
      </datalist>
    </>
  );
}

export default ScheduleSearchInput;
