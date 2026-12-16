const stageLabels = {
    loading: 'Pobieranie danych zajęć i ustawień',
    preparing: 'Przygotowywanie ograniczeń i dostępności',
    solving: 'Układanie planu przez solver',
    saving: 'Zapisywanie planu i raportu',
    completed: 'Generowanie zakończone',
    failed: 'Generowanie przerwane',
    'progress-unavailable': 'Nie można odczytać postępu; generowanie nadal trwa.',
};

function GenerationProgress({ progress, elapsedSeconds }) {
    const stage = progress?.stage || 'loading';
    const label = progress?.message || stageLabels[stage] || 'Generowanie planu';
    const details = progress?.details || {};

    return (
        <div className="generation-progress" role="status" aria-live="polite">
            <div className="generation-progress-heading">
                <strong>{label}</strong>
                <span>{(Number(elapsedSeconds) || 0).toFixed(1)} s</span>
            </div>
            <div
                className="generation-progress-track"
                role="progressbar"
                aria-label={label}
                aria-valuetext={`Etap: ${label}`}
            >
                <div className={`generation-progress-indicator ${stage === 'completed' ? 'is-complete' : ''}`} />
            </div>
            {details.itemCount != null && (
                <small>
                    Zajęcia: {details.itemCount}
                    {details.roomCount != null ? ` · sale: ${details.roomCount}` : ''}
                    {details.slotCount != null ? ` · możliwe początki: ${details.slotCount}` : ''}
                    {details.algorithm ? ` · metoda: ${details.algorithm === 'cp-sat' ? 'CP-SAT' : 'heurystyczna'}` : ''}
                </small>
            )}
        </div>
    );
}

export default GenerationProgress;
