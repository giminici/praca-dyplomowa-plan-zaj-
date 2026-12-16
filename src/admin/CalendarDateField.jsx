import { useRef } from 'react';

export default function CalendarDateField({ id, name, label, value, onChange, min, max }) {
  const inputRef = useRef(null);

  const openCalendar = () => {
    try {
      if (typeof inputRef.current?.showPicker === 'function') {
        inputRef.current.showPicker();
      } else {
        inputRef.current?.focus();
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  return (
    <div className="period-date-field">
      <label htmlFor={id}>{label}</label>
      <div className="period-date-control">
        <input
          ref={inputRef}
          id={id}
          type="date"
          name={name}
          value={value || ''}
          min={min}
          max={max}
          onChange={onChange}
        />
        <button type="button" onClick={openCalendar} aria-label={`Otwórz kalendarz: ${label}`}>
          Kalendarz
        </button>
      </div>
    </div>
  );
}