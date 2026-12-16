import { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import '../App.css';

const formatDate = (date) => {
    const [year, month, day] = String(date).split('-');
    return year && month && day ? `${day}.${month}.${year}` : String(date);
};

const formatSessionDateRange = (session) => {
    const startDate = formatDate(session.startDate);
    return session.startDate === session.endDate
        ? startDate
        : `${startDate} – ${formatDate(session.endDate)}`;
};

function WeekendSessions() {
    const [sessions, setSessions] = useState([]);
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [status, setStatus] = useState('');

    useEffect(() => {
        let cancelled = false;

        const fetchSessions = async () => {
            setLoading(true);
            setError('');
            try {
                const result = await apiFetch('/planista/zjazdy');
                if (!cancelled) setSessions(result.sessions || []);
            } catch (fetchError) {
                if (!cancelled) setError(fetchError.message || 'Nie udało się pobrać terminów zjazdów.');
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        void fetchSessions();
        return () => {
            cancelled = true;
        };
    }, []);

    const handleAddSession = async (event) => {
        event.preventDefault();
        if (!startDate || !endDate || endDate < startDate) return;

        setSaving(true);
        setError('');
        setStatus('');
        try {
            const result = await apiFetch('/planista/zjazdy', {
                method: 'POST',
                body: JSON.stringify({ startDate, endDate }),
            });
            setSessions((current) => (
                [...current.filter((session) => session.id !== result.session.id), result.session]
                    .sort((left, right) => left.startDate.localeCompare(right.startDate))
            ));
            setStartDate('');
            setEndDate('');
            setStatus('Dodano termin zjazdu.');
        } catch (saveError) {
            setError(saveError.message || 'Nie udało się zapisać terminu zjazdu.');
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteSession = async (session) => {
        setError('');
        setStatus('');
        try {
            await apiFetch(`/planista/zjazdy/${session.id}`, { method: 'DELETE' });
            setSessions((current) => current.filter((item) => item.id !== session.id));
            setStatus('Usunięto termin zjazdu.');
        } catch (deleteError) {
            setError(deleteError.message || 'Nie udało się usunąć terminu zjazdu.');
        }
    };

    return (
        <div className="student-menu-page plan-viewer-page">
            <div className="student-plan-card">
                <div className="plan-header">
                    <h2>Organizacja zjazdów — studia niestacjonarne</h2>
                </div>

                <p>Dodawaj i przeglądaj zakresy dat zjazdów. Terminy są niezależne od planu zajęć i dni specjalnych.</p>
                {error && <p className="error-message">{error}</p>}
                {status && <p className="plan-edit-status" role="status">{status}</p>}

                <form onSubmit={handleAddSession} className="form-row" style={{ alignItems: 'end', marginTop: '1rem', gap: '12px', display: 'flex', flexWrap: 'wrap' }}>
                    <label>
                        Zjazd od
                        <input
                            type="date"
                            value={startDate}
                            onChange={(event) => {
                                setStartDate(event.target.value);
                                if (endDate && event.target.value > endDate) setEndDate(event.target.value);
                            }}
                            required
                            disabled={saving}
                        />
                    </label>
                    <label>
                        Zjazd do
                        <input
                            type="date"
                            value={endDate}
                            min={startDate || undefined}
                            onChange={(event) => setEndDate(event.target.value)}
                            required
                            disabled={saving}
                        />
                    </label>
                    <button type="submit" disabled={!startDate || !endDate || endDate < startDate || saving}>
                        {saving ? 'Zapisywanie...' : 'Dodaj zjazd'}
                    </button>
                </form>

                <h3 style={{ marginTop: '1.5rem' }}>Zaplanowane terminy</h3>
                {loading ? (
                    <p>Ładowanie terminów zjazdów...</p>
                ) : sessions.length > 0 ? (
                    <ul className="session-date-list">
                        {sessions.map((session) => (
                            <li key={session.id}>
                                {formatSessionDateRange(session)}
                                <button type="button" onClick={() => void handleDeleteSession(session)}>Usuń</button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p>Nie dodano jeszcze żadnych terminów zjazdów.</p>
                )}
            </div>
        </div>
    );
}

export default WeekendSessions;
