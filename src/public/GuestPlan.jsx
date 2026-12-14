import { useState, useEffect, useMemo } from 'react';
import { apiFetch } from '../api';
import PlanViewer from '../planist/PlanViewer.jsx';
import GroupCompositionViewer from '../planist/GroupCompositionViewer.jsx';
import '../App.css';
import {
    collectGuestPlanFilters,
    filterGuestPlanData,
    getCurrentGuestPlanSnapshots,
} from './guestPlanFilters.js';
import SchedulePlanSelection from '../shared/SchedulePlanSelection.jsx';
import ScheduleSearchInput from '../shared/ScheduleSearchInput.jsx';
import {
    getPlanWeekDateRange,
    getPlanWeekNumber,
    isPlanEntryInAcademicPeriod,
    isPlanEntryInSessionRange,
    isPlanEntryInWeek,
    isPlanEntryOnPublicHoliday,
} from './guestPlanWeeks.js';
import {
    getOverrideTargetDayLabel,
    normalizeScheduleDay,
    normalizeOverrideDate,
    scheduleDayNames,
} from '../planist/dayOverrides.js';

const sourceDayInGenitive = {
    monday: 'poniedziałku',
    tuesday: 'wtorku',
    wednesday: 'środy',
    thursday: 'czwartku',
    friday: 'piątku',
    saturday: 'soboty',
    sunday: 'niedzieli',
};

const formatSpecialDayMessage = (override) => {
    const date = normalizeOverrideDate(override.date);
    if (!date) return '';
    const formattedDate = new Date(`${date}T12:00:00`).toLocaleDateString('pl-PL', {
        day: 'numeric',
        month: 'long',
    });
    const targetDay = String(getOverrideTargetDayLabel(date) || '').toLocaleLowerCase('pl-PL');
    const sourceDayKey = normalizeScheduleDay(override.sourceDay);
    const sourceDay = sourceDayInGenitive[sourceDayKey]
        || String(scheduleDayNames[override.sourceDay] || override.sourceDay || '').toLocaleLowerCase('pl-PL');
    return `${formattedDate} (${targetDay}) – zajęcia wg. planu z ${sourceDay}.`;
};

const formatSessionDateRange = (session) => {
    const formatDate = (date) => new Date(`${date}T12:00:00`).toLocaleDateString('pl-PL');
    const startDate = formatDate(session.startDate);
    return session.startDate === session.endDate
        ? startDate
        : `${startDate}–${formatDate(session.endDate)}`;
};

function GuestPlan() {
    const [plansData, setPlansData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [dayOverrideError, setDayOverrideError] = useState('');
    const [sessionLoadError, setSessionLoadError] = useState('');
    const [sessions, setSessions] = useState([]);
    const [activeView, setActiveView] = useState('plan');
    const [groupViewStudyMode, setGroupViewStudyMode] = useState('STAC');
    const [filterText, setFilterText] = useState('');
    const [selection, setSelection] = useState(null);
    const [lecturerFilter, setLecturerFilter] = useState('all');
    const [roomFilter, setRoomFilter] = useState('all');
    const [selectedWeek, setSelectedWeek] = useState(() => getPlanWeekNumber(new Date()));
    const [selectedSessionId, setSelectedSessionId] = useState('');

    useEffect(() => {
        let cancelled = false;
        const fetchSessions = async () => {
            try {
                const result = await apiFetch('/planista/zjazdy');
                if (cancelled) return;
                const availableSessions = Array.isArray(result.sessions) ? result.sessions : [];
                setSessions(availableSessions);
                const today = new Date().toISOString().slice(0, 10);
                const defaultSession = availableSessions.find((session) => (
                    session.startDate <= today && session.endDate >= today
                )) || availableSessions.find((session) => session.startDate >= today)
                    || availableSessions[availableSessions.length - 1];
                setSelectedSessionId(defaultSession ? String(defaultSession.id) : '');
            } catch (sessionError) {
                if (!cancelled) setSessionLoadError(sessionError.message || 'Nie udało się pobrać terminów zjazdów.');
            }
        };
        void fetchSessions();
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        const fetchLatestPlans = async () => {
            setLoading(true);
            setError('');
            setDayOverrideError('');
            try {
                const listedPlans = await apiFetch('/plan/list?currentOnly=true&publishedOnly=true');
                const latestSnapshots = getCurrentGuestPlanSnapshots(listedPlans);
                if (latestSnapshots.length === 0) {
                    if (cancelled) return;
                    setPlansData({ results: {}, metadata: null, isEmpty: true });
                    return;
                }

                const loadedPlans = await Promise.all(
                    latestSnapshots.map(async (snapshot) => {
                        const [results, overrideResult] = await Promise.all([
                            apiFetch(`/plan/structured/${snapshot.planId}`),
                            apiFetch(`/plan/${snapshot.planId}/day-overrides`)
                                .then((response) => ({ overrides: response.overrides || [] }))
                                .catch((overrideError) => ({ error: overrideError })),
                        ]);
                        return {
                            snapshot,
                            results,
                            overrides: overrideResult.overrides || [],
                            overrideError: overrideResult.error,
                        };
                    })
                );
                if (cancelled) return;
                const failedOverrideLoad = loadedPlans.find(({ overrideError }) => overrideError)?.overrideError;
                if (failedOverrideLoad) {
                    setDayOverrideError(failedOverrideLoad.message);
                }

                const results = {};
                const dayOverrides = loadedPlans.flatMap(({ overrides }) => overrides);
                loadedPlans.forEach(({ snapshot, results: reportResults }) => {
                    Object.entries(reportResults || {}).forEach(([planKey, variant]) => {
                        if (!snapshot.planKeys.includes(planKey)) return;
                        results[planKey] = { ...variant, planId: snapshot.planId };
                    });
                });
                const latestPlan = [...latestSnapshots].sort((left, right) => (
                    new Date(right.date || 0) - new Date(left.date || 0)
                    || Number(right.planId) - Number(left.planId)
                ))[0];
                setPlansData({
                    results,
                    metadata: {
                        data_utworzenia: latestPlan?.date,
                        opis: latestPlan?.label || 'Aktualne opublikowane plany',
                        dayOverrides,
                    },
                });
            } catch (err) {
                if (cancelled) return;
                setError(err.message);
                setPlansData({ results: {}, metadata: null, isEmpty: true });
            } finally {
                if (!cancelled) setLoading(false);
            }
        };
        fetchLatestPlans();
        return () => {
            cancelled = true;
        };
    }, []);

    const activeStudyModeFilter = selection?.studyMode || 'all';
    const selectedSession = sessions.find((session) => String(session.id) === selectedSessionId) || null;
    const isPartTimeSessionView = activeStudyModeFilter === 'NSTAC';

    const { availableLecturers, availableRooms } = useMemo(() => collectGuestPlanFilters(plansData), [plansData]);
    const searchEntries = useMemo(
        () => Object.values(plansData?.results || {}).flatMap((plan) => (Array.isArray(plan?.plan) ? plan.plan : [])),
        [plansData],
    );
    const specialDays = useMemo(
        () => [...new Map((plansData?.metadata?.dayOverrides || [])
            .map((override) => {
                const date = normalizeOverrideDate(override.date);
                return date ? [`${date}|${override.sourceDay}`, { ...override, date }] : null;
            })
            .filter(Boolean)).values()],
        [plansData],
    );

    const filteredPlansData = useMemo(() => {
        if (!plansData) return null;

        const filtered = filterGuestPlanData(plansData, {
            filterText,
            specFilter: selection?.semester === '1' ? selection.direction : 'all',
            semesterFilter: selection?.semester || 'all',
            studyModeFilter: activeStudyModeFilter,
            lecturerFilter,
            roomFilter,
        });
        if (!filtered) return filtered;
        const visibleDayOverrides = plansData.metadata?.dayOverrides || [];
        return {
            ...filtered,
            metadata: { ...filtered.metadata, dayOverrides: visibleDayOverrides },
            results: Object.fromEntries(
                Object.entries(filtered.results || {}).map(([key, variant]) => [
                    key,
                    {
                        ...variant,
                        overrideSourcePlan: variant.plan || [],
                        plan: (variant.plan || []).filter((entry) => (
                            isPartTimeSessionView
                                ? selectedSession && isPlanEntryInSessionRange(entry, selectedSession, key.split('|')[0])
                                : isPlanEntryInWeek(entry, selectedWeek)
                                    && isPlanEntryInAcademicPeriod(entry, key.split('|')[0], selectedWeek)
                                    && !isPlanEntryOnPublicHoliday(entry, selectedWeek)
                        )),
                    },
                ])
            ),
        };
    }, [plansData, filterText, selection, activeStudyModeFilter, lecturerFilter, roomFilter, selectedWeek, selectedSession, isPartTimeSessionView]);

    return (
        <div className="student-menu-page plan-viewer-page">
            <div className="student-plan-card">
                <div className="plan-header">
                    <h2>{activeView === 'group' ? 'Składy grup' : 'Podgląd planu zajęć'}</h2>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <button type="button" className="card-back-button" onClick={() => setActiveView('plan')}>Plan</button>
                        <button type="button" className="card-back-button" onClick={() => setActiveView('group')}>Składy grup</button>
                    </div>
                </div>

                {loading && <p>Ładowanie planu...</p>}
                {error && <p className="error-message">{error}</p>}
                {!loading && !error && dayOverrideError && (
                    <p className="error-message" role="alert">
                        Plan wyświetla się bez zmian dla dni specjalnych: {dayOverrideError}.
                        Sprawdź, czy migracja `add_plan_day_overrides.sql` została zastosowana do bazy danych.
                    </p>
                )}

                {!loading && !error && filteredPlansData && (
                    <>
                        {plansData.isEmpty ? (
                            <div className="empty-state">
                                <p>Żaden plan zajęć nie został jeszcze opublikowany.</p>
                                <p>Zapraszamy wkrótce!</p>
                            </div>
                        ) : (
                            <>
                                {activeView === 'group' ? (
                                    <>
                                        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
                                            <button
                                                type="button"
                                                className="card-back-button"
                                                onClick={() => setGroupViewStudyMode('STAC')}
                                                style={{
                                                    width: 'auto',
                                                    ...(groupViewStudyMode !== 'STAC' && { background: '#f0f0f0', color: '#333', boxShadow: 'none' })
                                                }}
                                            >
                                                Stacjonarne (STAC)
                                            </button>
                                            <button
                                                type="button"
                                                className="card-back-button"
                                                onClick={() => setGroupViewStudyMode('NSTAC')}
                                                style={{ width: 'auto', ...(groupViewStudyMode !== 'NSTAC' && { background: '#f0f0f0', color: '#333', boxShadow: 'none' }) }}
                                            >
                                                Niestacjonarne (NSTAC)
                                            </button>
                                        </div>
                                        <GroupCompositionViewer studyMode={groupViewStudyMode} />
                                    </>
                                ) : (
                                    <>
                                        <ScheduleSearchInput
                                            id="guest-plan-search"
                                            entries={searchEntries}
                                            placeholder="Filtruj zajęcia (np. nazwa, prowadzący, sala, typ, grupa)..."
                                            value={filterText}
                                            onChange={setFilterText}
                                            style={{ width: '100%', padding: '0.5rem', boxSizing: 'border-box' }}
                                        />
                                        <SchedulePlanSelection
                                            planKeys={Object.keys(plansData?.results || {})}
                                            selection={selection}
                                            onSelect={(nextSelection) => {
                                                setSelection(nextSelection);
                                                setLecturerFilter('all');
                                                setRoomFilter('all');
                                            }}
                                        />
                                        {selection && (
                                            <>
                                        <div className="plan-filter-container" style={{ display: 'flex', gap: '1rem', alignItems: 'center', margin: '1rem 0', paddingBottom: '1rem', borderBottom: '1px solid #eee', flexWrap: 'wrap' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                <label htmlFor="lecturer-filter" style={{ whiteSpace: 'nowrap', fontWeight: 'bold' }}>Wykładowca:</label>
                                                <select
                                                    id="lecturer-filter"
                                                    value={lecturerFilter}
                                                    onChange={(e) => setLecturerFilter(e.target.value)}
                                                    style={{ padding: '0.5rem', boxSizing: 'border-box' }}
                                                >
                                                    {availableLecturers.map((lecturer) => (
                                                        <option key={lecturer} value={lecturer}>{lecturer === 'all' ? 'Wszyscy' : lecturer}</option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                <label htmlFor="room-filter" style={{ whiteSpace: 'nowrap', fontWeight: 'bold' }}>Sala:</label>
                                                <select
                                                    id="room-filter"
                                                    value={roomFilter}
                                                    onChange={(e) => setRoomFilter(e.target.value)}
                                                    style={{ padding: '0.5rem', boxSizing: 'border-box' }}
                                                >
                                                    {availableRooms.map((room) => (
                                                        <option key={room} value={room}>{room === 'all' ? 'Wszystkie' : room}</option>
                                                    ))}
                                                </select>
                                            </div>
                                        </div>
                                        {isPartTimeSessionView ? (
                                            <>
                                                <div className="guest-week-navigation" role="group" aria-label="Wybór zjazdu">
                                                    <label htmlFor="guest-plan-session">Zjazd:</label>
                                                    <select
                                                        id="guest-plan-session"
                                                        value={selectedSessionId}
                                                        onChange={(event) => setSelectedSessionId(event.target.value)}
                                                        disabled={sessions.length === 0}
                                                    >
                                                        {sessions.map((session) => (
                                                            <option key={session.id} value={session.id}>
                                                                {formatSessionDateRange(session)}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>
                                                {sessionLoadError && <p className="error-message" role="alert">{sessionLoadError}</p>}
                                                {!sessionLoadError && sessions.length === 0 && (
                                                    <p>Nie dodano jeszcze terminów zjazdów dla studiów niestacjonarnych.</p>
                                                )}
                                            </>
                                        ) : (
                                            <div className="guest-week-navigation" role="group" aria-label="Nawigacja po tygodniach planu">
                                                <button
                                                    type="button"
                                                    className="card-back-button"
                                                    aria-label="Poprzedni tydzień"
                                                    disabled={selectedWeek <= 1}
                                                    onClick={() => setSelectedWeek((week) => Math.max(1, week - 1))}
                                                >
                                                    « Poprzedni
                                                </button>
                                                <label htmlFor="guest-plan-week">Tydzień zajęć:</label>
                                                <select
                                                    id="guest-plan-week"
                                                    value={selectedWeek}
                                                    onChange={(event) => setSelectedWeek(Number(event.target.value))}
                                                >
                                                    {Array.from({ length: 52 }, (_, index) => index + 1).map((week) => (
                                                        <option key={week} value={week}>
                                                            Tydzień {week} ({getPlanWeekDateRange(week)})
                                                        </option>
                                                    ))}
                                                </select>
                                                <button
                                                    type="button"
                                                    className="card-back-button"
                                                    aria-label="Następny tydzień"
                                                    disabled={selectedWeek >= 52}
                                                    onClick={() => setSelectedWeek((week) => Math.min(52, week + 1))}
                                                >
                                                    Następny »
                                                </button>
                                            </div>
                                        )}
                                        {!isPartTimeSessionView && specialDays.length > 0 && (
                                            <div className="guest-special-day-notice" role="note" aria-live="polite">
                                                <strong>Dni specjalne w planie:</strong>
                                                {specialDays.map((override) => (
                                                    <div className="guest-special-day-notice__item" key={`${override.date}|${override.sourceDay}`}>
                                                        <p>{formatSpecialDayMessage(override)}</p>
                                                        <button
                                                            type="button"
                                                            className="guest-special-day-notice__button"
                                                            aria-label={`Pokaż tydzień z dniem specjalnym ${formatSpecialDayMessage(override)}`}
                                                            onClick={() => setSelectedWeek(getPlanWeekNumber(new Date(`${override.date}T12:00:00`)))}
                                                        >
                                                            {getPlanWeekNumber(new Date(`${override.date}T12:00:00`)) === selectedWeek
                                                                ? 'Wyświetlany tydzień'
                                                                : 'Pokaż ten tydzień'}
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                        <PlanViewer
                                                plansData={filteredPlansData}
                                                weekNumber={isPartTimeSessionView ? null : selectedWeek}
                                                showVariantSelector={false}
                                        />
                                            </>
                                        )}
                                    </>
                                )}
                            </>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

export default GuestPlan;
