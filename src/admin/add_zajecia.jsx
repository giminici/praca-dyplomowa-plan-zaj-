import { useMemo } from 'react'
import CalendarDateField from './CalendarDateField.jsx';

export default function AddZajecia({ style, title = 'Dodaj zajęcia', formData = {}, status = {}, subjects = [], rooms = [], lecturers = [], weekdays = [], classTypes = [], onChange, onCancel, onSave }) {


  const handleChange = (e) => {
    const { name, options } = e.target;
    if (name === 'allowedDays') {
      const selectedDays = Array.from(options)
        .filter(option => option.selected)
        .map(option => option.value);
      onChange({ target: { name, value: selectedDays } });
    } else {
      onChange(e);
    }
  }

  const normalizeTime = (value) => {
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmed)) {
      return `${trimmed}:00`
    }
    return trimmed
  }

  const handleSubmit = (e) => {
    e.preventDefault()
    onSave({
      subjectId: formData.subjectId || '',
      przedmiot_id: formData.subjectId ? Number(formData.subjectId) : null,
      lecturerId: formData.lecturerId || '',
      wykladowca_id: formData.lecturerId ? Number(formData.lecturerId) : null,
      type: formData.type || null,
      typ: formData.type || null,
      time: normalizeTime(formData.time || ''),
      czas: normalizeTime(formData.time || ''),
      roomId: formData.roomId || '',
      sala_id: formData.roomId ? Number(formData.roomId) : null,
      grupa: formData.groupId ? Number(formData.groupId) : null,
      groupId: formData.groupId || '',
      data_rozpoczecia: formData.data_rozpoczecia || null,
      data_zakonczenia: formData.data_zakonczenia || null,
      tydzien_od: formData.tydzien_od ? Number(formData.tydzien_od) : null,
      tydzien_do: formData.tydzien_do ? Number(formData.tydzien_do) : null,
      cykl_tygodniowy: formData.cykl_tygodniowy || 'co_tydzien',
      allowedDays: formData.allowedDays || [],
    })
  }

  const selectedSubjectTryb = useMemo(() => {
    if (!formData.subjectId) return null
    const subject = subjects.find(s => s.id === Number(formData.subjectId))
    return subject?.tryb || null
  }, [formData.subjectId, subjects])

  return (
    <div className="student-menu-page" style={style}>
      <div className="student-plan-card admin-form-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">{title}</div>
            <h1>{title}</h1>
            <p className="plan-subtitle">Wypełnij formularz, aby dodać nowe zajęcia.</p>
          </div>
        </div>


        {status.message && (
          <div className={`admin-status-message ${status.type || ''}`} style={{ margin: '1rem 0', padding: '0.75rem', borderRadius: '4px' }}>
            {status.message}
          </div>
        )}
        <form className="admin-student-form" onSubmit={handleSubmit}>
          <label>
            Wykładowca
            <select
              name="lecturerId"
              value={formData.lecturerId || ''}
              onChange={handleChange}
            >
              <option value="">Brak wykładowcy</option>
              {lecturers.map((lect) => (
                <option key={lect.id} value={lect.id}>
                  {lect.firstName && lect.lastName
                    ? `${lect.firstName} ${lect.lastName}${lect.title ? `, ${lect.title}` : ''}`
                    : (lect.id ? `ID: ${lect.id}` : '')}
                </option>
              ))}
            </select>
          </label>

          <label>
            Przedmiot
            <select name="subjectId" value={formData.subjectId || ''} onChange={handleChange} required>
              <option value="">Wybierz przedmiot</option>
              {subjects.map((subject) => (
                <option key={subject.id} value={subject.id}>
                  {subject.name || `Przedmiot ${subject.id}`} {subject.tryb ? `(${subject.tryb})` : ''}
                </option>
              ))}
            </select>
          </label>

          <label>
            Tryb studiów (z przedmiotu)
            <select disabled value={selectedSubjectTryb || ''}>
              {selectedSubjectTryb ? (
                <option value={selectedSubjectTryb}>{selectedSubjectTryb}</option>
              ) : (
                <option value="">Wybierz przedmiot</option>
              )}
            </select>
          </label>

          {subjects.length === 0 && (
            <div style={{ color: '#b22222', marginBottom: '1rem' }}>
              Brak dostępnych przedmiotów. Najpierw dodaj przedmiot w sekcji "Przedmioty".
            </div>
          )}


          <label>
            Typ
            <select name="type" value={formData.type || ''} onChange={handleChange} required>
              <option value="">Wybierz typ</option>
              {(classTypes || []).map(option => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            Czas
            <input
              type="text"
              name="time"
              placeholder="HH:MM:SS"
              value={formData.time || ''}
              onChange={handleChange}
              required
            />
          </label>

          <label>
            Sala
            <select name="roomId" value={formData.roomId || ''} onChange={handleChange}>
              <option value="">— brak / nie ustawiaj —</option>
              {(rooms || []).map((r) => (
                <option key={r.id_sala ?? r.id} value={r.id_sala ?? r.id}>
                  {r.nazwa || r.budynek ? `${r.nazwa || r.id} (${r.budynek || '-'})` : `Sala ${(r.id_sala ?? r.id)}`}
                </option>
              ))}
            </select>

          </label>

          <label>
            Grupa
            <input
              type="number"
              name="groupId"
              placeholder="np. 1 (opcjonalnie)"
              value={formData.groupId || ''}
              onChange={handleChange}
            />
          </label>

          <label>
            Dozwolone dni tygodnia (opcjonalnie)
            <select
              name="allowedDays"
              multiple
              value={formData.allowedDays || []}
              onChange={handleChange}
              style={{ height: '150px' }}
            >
              {weekdays.map(day => (
                <option key={day.value} value={day.value}>{day.label}</option>
              ))}
            </select>
          </label>

          <fieldset className="class-period-fieldset">
            <legend>Okres realizacji</legend>
            <p>Wybierz datę pierwszych i ostatnich zajęć w kalendarzu.</p>
            <div className="class-period-fields">
              <CalendarDateField
                id="class-start-date"
                name="data_rozpoczecia"
                label="Pierwsze zajęcia"
                value={formData.data_rozpoczecia}
                max={formData.data_zakonczenia || undefined}
                onChange={handleChange}
              />
              <CalendarDateField
                id="class-end-date"
                name="data_zakonczenia"
                label="Ostatnie zajęcia"
                value={formData.data_zakonczenia}
                min={formData.data_rozpoczecia || undefined}
                onChange={handleChange}
              />
            </div>
          </fieldset>

          <details className="class-week-options">
            <summary>Ustaw tygodnie semestru i częstotliwość</summary>
            <div className="class-period-fields">
              <label>
                Tydzień rozpoczęcia
                <input type="number" name="tydzien_od" min="1" max="52" value={formData.tydzien_od ?? ''}
                  required={formData.cykl_tygodniowy === 'co_2_tygodnie' || Boolean(formData.tydzien_do)} onChange={handleChange} />
              </label>
              <label>
                Tydzień zakończenia
                <input type="number" name="tydzien_do" min={formData.tydzien_od || 1} max="52"
                  value={formData.tydzien_do ?? ''} onChange={handleChange} />
              </label>
              <label>
                Częstotliwość
                <select name="cykl_tygodniowy" value={formData.cykl_tygodniowy || 'co_tydzien'} onChange={handleChange}>
                  <option value="co_tydzien">Co tydzień</option>
                  <option value="co_2_tygodnie">Co 2 tygodnie</option>
                </select>
              </label>
            </div>
            <small>Przy cyklu co 2 tygodnie tydzień rozpoczęcia wyznacza pierwsze spotkanie.</small>
          </details>


          <div className="admin-form-actions">
            <button type="submit" disabled={subjects.length === 0}>Zapisz</button>
            <button type="button" className="card-back-button" onClick={onCancel}>
              Anuluj
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
