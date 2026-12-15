import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api';
import PlannerWorkspaceSwitch from './PlannerWorkspaceSwitch.jsx';
import '../App.css';
import {
  formatAvailabilityProposalDate,
  getAvailabilityProposalLecturerName,
  summarizeAvailabilityProposal,
} from './availabilityProposalUtils.js';

const weekdays = [
  { value: 'Poniedzialek', label: 'Poniedziałek' },
  { value: 'Wtorek', label: 'Wtorek' },
  { value: 'Sroda', label: 'Środa' },
  { value: 'Czwartek', label: 'Czwartek' },
  { value: 'Piatek', label: 'Piątek' },
  { value: 'Sobota', label: 'Sobota' },
  { value: 'Niedziela', label: 'Niedziela' },
];

const parseTime = (value) => {
  if (typeof value !== 'string') return null;
  const [hours, minutes] = value.split(':').map((part) => Number(part));
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;
  return hours * 60 + minutes;
};

const formatTime = (minutes) => {
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mins = String(minutes % 60).padStart(2, '0');
  return `${hours}:${mins}`;
};

const getCurrentAcademicYear = () => {
  const now = new Date();
  const year = now.getFullYear();
  return now.getMonth() >= 9 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
};

const getAcademicYearOptions = () => {
  const start = Number(getCurrentAcademicYear().split('/')[0]);
  return Array.from({ length: 4 }, (_, index) => {
    const year = start - 1 + index;
    return `${year}/${year + 1}`;
  });
};

const normalizeAcademicYear = (value) => {
  const match = String(value || '').trim().match(/^(\d{4})\/+\d{2,4}$/);
  if (!match) return String(value || '').trim();
  const start = Number(match[1]);
  return `${start}/${start + 1}`;
};

function AvailabilityGridEditor({ availability, onChange }) {
  const timeSlots = useMemo(() => {
    const slots = [];
    for (let hour = 8; hour < 22; hour += 1) {
      for (let minute = 0; minute < 60; minute += 15) {
        slots.push(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
      }
    }
    return slots;
  }, []);

  const selectedSlots = useMemo(() => {
    const result = new Map();
    Object.entries(availability || {}).forEach(([day, config]) => {
      if (!config?.enabled || !Array.isArray(config.segments)) return;
      config.segments.forEach((segment) => {
        const start = parseTime(segment.start);
        const end = parseTime(segment.end);
        if (start == null || end == null) return;
        for (let time = start; time < end; time += 15) {
          result.set(`${day}|${formatTime(time)}`, true);
        }
      });
    });
    return result;
  }, [availability]);

  const [dragMode, setDragMode] = useState(null);

  const applySlotChange = (day, time, mode) => {
    const nextSlots = new Map(selectedSlots);
    const key = `${day}|${time}`;
    if (mode === 'select') nextSlots.set(key, true);
    else nextSlots.delete(key);

    const nextAvailability = {};
    weekdays.forEach((weekday) => {
      const daySlots = timeSlots
        .filter((slot) => nextSlots.has(`${weekday.value}|${slot}`))
        .map((slot) => ({ time: slot, minutes: parseTime(slot) }))
        .sort((left, right) => left.minutes - right.minutes);

      const segments = [];
      let current = null;
      daySlots.forEach((slot) => {
        if (!current) {
          current = { start: slot.time, end: formatTime(slot.minutes + 15), endMinutes: slot.minutes + 15 };
        } else if (slot.minutes === current.endMinutes) {
          current.end = formatTime(slot.minutes + 15);
          current.endMinutes = slot.minutes + 15;
        } else {
          delete current.endMinutes;
          segments.push(current);
          current = { start: slot.time, end: formatTime(slot.minutes + 15), endMinutes: slot.minutes + 15 };
        }
      });
      if (current) {
        delete current.endMinutes;
        segments.push(current);
      }
      nextAvailability[weekday.value] = { enabled: segments.length > 0, segments };
    });
    onChange(nextAvailability);
  };

  useEffect(() => {
    const stopDragging = () => setDragMode(null);
    window.addEventListener('mouseup', stopDragging);
    return () => window.removeEventListener('mouseup', stopDragging);
  }, []);

  return (
    <div className="availability-grid-editor" onMouseLeave={() => setDragMode(null)}>
      <div className="availability-grid-toolbar">
        <div className="availability-grid-legend">
          <span><i className="availability-legend-swatch availability-legend-swatch--available" /> Dostępny</span>
          <span><i className="availability-legend-swatch availability-legend-swatch--unavailable" /> Niedostępny</span>
        </div>
        <span className="availability-grid-count">Wybrane przedziały: <strong>{selectedSlots.size}</strong></span>
      </div>
      <div className="availability-grid-scroll">
        <table className="availability-grid-table">
          <thead>
            <tr>
              <th className="time-header-cell">Godzina</th>
              {weekdays.map((day) => <th key={day.value} className="day-header-cell">{day.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {timeSlots.map((time) => (
              <tr key={time}>
                <td className="time-body-cell">{time}</td>
                {weekdays.map((day) => {
                  const selected = selectedSlots.has(`${day.value}|${time}`);
                  return (
                    <td
                      key={`${day.value}|${time}`}
                      className={`slot-cell ${selected ? 'selected' : ''}`}
                      title={`${day.label}, ${time} - ${selected ? 'dostępny' : 'niedostępny'}`}
                      onMouseDown={() => {
                        const mode = selected ? 'deselect' : 'select';
                        setDragMode(mode);
                        applySlotChange(day.value, time, mode);
                      }}
                      onMouseEnter={() => {
                        if (dragMode) applySlotChange(day.value, time, dragMode);
                      }}
                    />
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function LecturerAvailability({ onOpenView }) {
  const [lecturers, setLecturers] = useState([]);
  const [selectedLecturerId, setSelectedLecturerId] = useState('');
  const [academicYear, setAcademicYear] = useState(getCurrentAcademicYear());
  const [studyMode, setStudyMode] = useState('STAC');
  const [availability, setAvailability] = useState({});
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [hasProposal, setHasProposal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [proposals, setProposals] = useState([]);
  const [proposalsLoading, setProposalsLoading] = useState(true);
  const [proposalsError, setProposalsError] = useState('');

  const loadProposals = useCallback(async () => {
    setProposalsLoading(true);
    try {
      const response = await apiFetch('/plan/availability/proposals');
      if (!response.ok) throw new Error('Nie udało się pobrać zgłoszeń dostępności.');
      const data = await response.json();
      setProposals(Array.isArray(data.proposals) ? data.proposals : []);
      setProposalsError('');
    } catch (loadError) {
      console.error('Błąd pobierania zgłoszeń dostępności:', loadError);
      setProposalsError(loadError.message || 'Nie udało się pobrać zgłoszeń dostępności.');
    } finally {
      setProposalsLoading(false);
    }
  }, []);

  useEffect(() => {
    const initialLoadId = window.setTimeout(() => {
      void loadProposals();
    }, 0);
    const intervalId = window.setInterval(() => {
      void loadProposals();
    }, 60000);
    return () => {
      window.clearTimeout(initialLoadId);
      window.clearInterval(intervalId);
    };
  }, [loadProposals]);

  useEffect(() => {
    const loadLecturers = async () => {
      try {
        const response = await apiFetch('/plan/options');
        if (!response.ok) throw new Error('Nie udało się pobrać listy prowadzących.');
        const data = await response.json();
        setLecturers((data.lecturerOptions || []).filter((item) => item?.value != null).map((item) => ({
          id: Number(item.value),
          name: item.label || `${item.imie || ''} ${item.nazwisko || ''}`.trim() || `Prowadzący ${item.value}`,
        })));
      } catch (loadError) {
        setError(loadError.message);
      }
    };
    loadLecturers();
  }, []);

  useEffect(() => {
    if (!selectedLecturerId) {
      return undefined;
    }

    const loadAvailability = async () => {
      setLoading(true);
      setError('');
      setMessage('');
      try {
        const response = await apiFetch(`/plan/wykladowca/${selectedLecturerId}/availability`);
        if (!response.ok) throw new Error('Nie udało się pobrać dostępności prowadzącego.');
        const data = await response.json();
        const records = (data.all || []).map((record) => ({
          ...record,
          rok_akademicki: normalizeAcademicYear(record.rok_akademicki),
        }));
        const record = records.find((item) =>
          item.rok_akademicki === academicYear
          && String(item.tryb_studiow).toUpperCase() === studyMode
          && String(item.semestr_numer).toUpperCase() === 'ALL'
        );
        const grid = record?.proposed?.availability || record?.approved || {};
        setSelectedRecord(record || {
          rok_akademicki: academicYear,
          semestr_numer: 'ALL',
          tryb_studiow: studyMode,
          specjalnosc: '',
        });
        setAvailability(grid);
        setHasProposal(Boolean(record?.proposed));
      } catch (loadError) {
        setError(loadError.message);
        setAvailability({});
      } finally {
        setLoading(false);
      }
    };
    loadAvailability();
    return undefined;
  }, [selectedLecturerId, academicYear, studyMode]);

  const handleLecturerChange = (value) => {
    setSelectedLecturerId(value);
    // Czyścimy dane poprzedniego prowadzącego od razu, bez synchronizacji w efekcie.
    setSelectedRecord(null);
    setAvailability({});
    setHasProposal(false);
    setMessage('');
    setError('');
  };

  const saveAvailability = async () => {
    if (!selectedLecturerId || !selectedRecord) return;
    setLoading(true);
    setError('');
    setMessage('');
    try {
      const response = await apiFetch(`/plan/wykladowca/${selectedLecturerId}/availability`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          availability,
          rok_akademicki: academicYear,
          semestr_numer: 'ALL',
          tryb_studiow: studyMode,
          specjalnosc: '',
        }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'Nie udało się zapisać dostępności.');
      }
      setHasProposal(false);
      setMessage('Dostępność została zatwierdzona i zapisana.');
      await loadProposals();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="student-menu-page" style={{ maxWidth: 'none', padding: '1rem 2rem' }}>
      <div className="student-plan-card admin-form-card" style={{ maxWidth: '1400px', margin: '0 auto' }}>
        <PlannerWorkspaceSwitch activeView="lecturerAvailability" onOpenView={onOpenView} />
        <div className="plan-header">
          <div className="plan-label">Planista</div>
          <h1>Zarządzanie dostępnością prowadzących</h1>
          <p className="plan-subtitle">Wybierz prowadzącego i zatwierdź dostępność dla całego roku akademickiego.</p>
        </div>

        <section className="availability-proposals" aria-labelledby="availability-proposals-title">
          <div className="availability-proposals__header">
            <div>
              <h2 id="availability-proposals-title">Oczekujące zgłoszenia dostępności</h2>
              <p>Lista odświeża się automatycznie co minutę.</p>
            </div>
            <div className="availability-proposals__actions">
              <span className="availability-proposals__count">{proposals.length}</span>
              <button type="button" onClick={loadProposals} disabled={proposalsLoading}>
                Odśwież
              </button>
            </div>
          </div>
          {proposalsError && <p className="generator-availability-message generator-availability-message--error" role="alert">{proposalsError}</p>}
          {proposalsLoading && <p className="availability-proposals__status" role="status">Pobieranie zgłoszeń...</p>}
          {!proposalsLoading && !proposalsError && proposals.length === 0 && (
            <p className="availability-proposals__empty">Brak oczekujących zgłoszeń.</p>
          )}
          {proposals.length > 0 && (
            <ul className="availability-proposals__list">
              {proposals.map((proposal) => {
                const studyModeLabel = ['NST', 'NSTAC'].includes(String(proposal.tryb_studiow).toUpperCase())
                  ? 'Niestacjonarne'
                  : 'Stacjonarne';
                const semesterLabel = String(proposal.semestr_numer).toUpperCase() === 'ALL'
                  ? 'Cały rok'
                  : `Semestr ${proposal.semestr_numer}`;
                const specializationLabel = proposal.specjalnosc
                  ? `Specjalność ${proposal.specjalnosc}`
                  : null;

                return (
                  <li className="availability-proposal" key={`${proposal.wykladowca_id}-${proposal.rok_akademicki}-${proposal.semestr_numer}-${proposal.tryb_studiow}-${proposal.specjalnosc || ''}`}>
                    <div className="availability-proposal__header">
                      <h3>{getAvailabilityProposalLecturerName(proposal)}</h3>
                      <time dateTime={proposal.submitted_at || undefined}>
                        {formatAvailabilityProposalDate(proposal.submitted_at)}
                      </time>
                    </div>
                    <p className="availability-proposal__scope">
                      {normalizeAcademicYear(proposal.rok_akademicki)} · {semesterLabel} · {studyModeLabel}
                      {specializationLabel && ` · ${specializationLabel}`}
                    </p>
                    <p className="availability-proposal__summary">
                      <strong>Dostępność:</strong> {summarizeAvailabilityProposal(proposal.availability)}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="generator-availability-controls">
          <label className="generator-availability-field">
            Prowadzący
            <select value={selectedLecturerId} onChange={(event) => handleLecturerChange(event.target.value)}>
              <option value="">-- wybierz prowadzącego --</option>
              {lecturers.map((lecturer) => (
                <option key={lecturer.id} value={lecturer.id}>{lecturer.name}</option>
              ))}
            </select>
          </label>
          <label className="generator-availability-field">
            Rok akademicki
            <select value={academicYear} onChange={(event) => setAcademicYear(event.target.value)}>
              {getAcademicYearOptions().map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
          <label className="generator-availability-field">
            Tryb studiów
            <select value={studyMode} onChange={(event) => setStudyMode(event.target.value)}>
              <option value="STAC">Stacjonarne</option>
              <option value="NSTAC">Niestacjonarne</option>
            </select>
          </label>
          <button type="button" className="generator-availability-save" onClick={saveAvailability} disabled={!selectedLecturerId || loading}>
            {hasProposal ? 'Zatwierdź dostępność roczną' : 'Zapisz dostępność roczną'}
          </button>
        </div>

        {message && <p className="generator-availability-message generator-availability-message--success">{message}</p>}
        {error && <p className="generator-availability-message generator-availability-message--error" role="alert">{error}</p>}
        {loading && <p className="generator-availability-message" role="status">Ładowanie dostępności...</p>}

        {!selectedLecturerId && (
          <div className="availability-grid-empty">
            <strong>Wybierz prowadzącego</strong>
            <span>Po wyborze zostanie pokazana jego dostępność na cały rok akademicki.</span>
          </div>
        )}
        {selectedLecturerId && !loading && (
          <AvailabilityGridEditor availability={availability} onChange={setAvailability} />
        )}
      </div>
    </div>
  );
}
