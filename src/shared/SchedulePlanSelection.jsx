import { useMemo, useState } from 'react';
import { getScheduleSemesters, scheduleDirections } from './schedulePlanSelectionUtils.js';
import '../App.css';

function SchedulePlanSelection({ planKeys, selection, onSelect }) {
  const [editing, setEditing] = useState(!selection);
  const [step, setStep] = useState(1);
  const [studyMode, setStudyMode] = useState(selection?.studyMode || '');
  const [direction, setDirection] = useState(selection?.direction || '');
  const [semester, setSemester] = useState(selection?.semester || '');

  const availableSemesters = useMemo(
    () => getScheduleSemesters(planKeys, studyMode, direction),
    [planKeys, studyMode, direction],
  );
  const directionLabel = scheduleDirections.find((item) => item.value === selection?.direction)?.label;
  const modeLabel = selection?.studyMode === 'STAC' ? 'Stacjonarne' : 'Niestacjonarne';

  const beginEditing = () => {
    setStudyMode(selection?.studyMode || '');
    setDirection(selection?.direction || '');
    setSemester(selection?.semester || '');
    setStep(1);
    setEditing(true);
  };

  if (selection && !editing) {
    return (
      <section className="schedule-plan-selection-summary" aria-label="Wybrany plan">
        <p>
          <strong>Wybrany plan:</strong> {modeLabel} · {directionLabel} · semestr {selection.semester}
        </p>
        <button type="button" className="admin-secondary-button" onClick={beginEditing}>
          Zmień wybór
        </button>
      </section>
    );
  }

  const advance = () => {
    if (step === 1 && studyMode) setStep(2);
    if (step === 2 && direction) {
      const semesters = getScheduleSemesters(planKeys, studyMode, direction);
      setSemester(semesters.includes(semester) ? semester : '');
      setStep(3);
    }
  };

  return (
    <section className="schedule-plan-selection" aria-labelledby="schedule-plan-selection-title">
      <p className="schedule-plan-selection-step">Widok {step} z 3</p>
      <h2 id="schedule-plan-selection-title">
        {step === 1 ? 'Wybierz tryb studiów' : step === 2 ? 'Wybierz kierunek' : 'Wybierz semestr'}
      </h2>

      {step === 1 && (
        <div className="schedule-plan-selection-options" role="group" aria-label="Tryb studiów">
          {[
            { value: 'STAC', label: 'Stacjonarne' },
            { value: 'NSTAC', label: 'Niestacjonarne' },
          ].map((option) => (
            <button
              key={option.value}
              type="button"
              className={studyMode === option.value ? 'schedule-plan-selection-option is-selected' : 'schedule-plan-selection-option'}
              aria-pressed={studyMode === option.value}
              onClick={() => setStudyMode(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      {step === 2 && (
        <div className="schedule-plan-selection-options" role="group" aria-label="Kierunek">
          {scheduleDirections.map((option) => (
            <button
              key={option.value}
              type="button"
              className={direction === option.value ? 'schedule-plan-selection-option is-selected' : 'schedule-plan-selection-option'}
              aria-pressed={direction === option.value}
              onClick={() => setDirection(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      {step === 3 && (
        <>
          <p className="admin-settings-help">
            W semestrze 1 harmonogramy są rozdzielone według kierunku. W semestrach 2–8 wyświetlany jest harmonogram danego trybu i semestru.
          </p>
          {availableSemesters.length > 0 ? (
            <div className="schedule-plan-selection-options" role="group" aria-label="Semestr">
              {availableSemesters.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={semester === option ? 'schedule-plan-selection-option is-selected' : 'schedule-plan-selection-option'}
                  aria-pressed={semester === option}
                  onClick={() => setSemester(option)}
                >
                  Semestr {option}
                </button>
              ))}
            </div>
          ) : (
            <p className="empty-state">Brak harmonogramów dla wybranego trybu i kierunku.</p>
          )}
        </>
      )}

      <div className="admin-form-actions">
        {step > 1 && (
          <button type="button" className="admin-secondary-button" onClick={() => setStep(step - 1)}>
            Wstecz
          </button>
        )}
        {step < 3 ? (
          <button type="button" onClick={advance} disabled={(step === 1 && !studyMode) || (step === 2 && !direction)}>
            Dalej
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                onSelect({ studyMode, direction, semester });
                setEditing(false);
              }}
              disabled={!semester}
            >
              Pokaż plan
            </button>
            {selection && (
              <button type="button" className="admin-secondary-button" onClick={() => setEditing(false)}>
                Anuluj
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export default SchedulePlanSelection;
