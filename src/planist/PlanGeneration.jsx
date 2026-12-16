import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../api';
import PlanViewer from './PlanViewer.jsx';
import GenerationProgress from './GenerationProgress.jsx';
import PlannerWorkspaceSwitch from './PlannerWorkspaceSwitch.jsx';
import { createGenerationId, useGenerationProgress } from './useGenerationProgress.js';
import { calculateManualPlanHours } from './manualPlanHours.js';
import {
    getGenerationPlanCollections,
    parseGenerationVariantKey,
} from '../admin/planGenerationUtils.mjs';
import '../App.css';

const dayOptions = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
const getUnscheduledCourseId = (item) => item?.sourceId ?? item?.courseId ?? item?.id ?? item?.zajecia_id;
const isUnscheduledCourse = (item, courseId) => {
    const itemId = getUnscheduledCourseId(item);
    return itemId != null && (
        String(itemId) === String(courseId)
        || String(itemId).startsWith(`${courseId}-`)
    );
};

function PlanGeneration({ onBack, onOpenView }) {
    const [options, setOptions] = useState({ semesterOptions: [], lecturerOptions: [], roomOptions: [], subjectOptions: [] });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [selectedSemesters, setSelectedSemesters] = useState([]);
    const [planDescription, setPlanDescription] = useState('');
    const [algorithm, setAlgorithm] = useState('cp-sat');
    const [generationResult, setGenerationResult] = useState(null);
    const [isGenerating, setIsGenerating] = useState(false);
    const [generationElapsedSeconds, setGenerationElapsedSeconds] = useState(0);
    const generationStartedAtRef = useRef(null);
    const [generationProgressId, setGenerationProgressId] = useState(null);
    const generationProgress = useGenerationProgress('/planista/generate/progress', generationProgressId, isGenerating);
    const [activeTab, setActiveTab] = useState('plan');
    const [manualOptionsByVariant, setManualOptionsByVariant] = useState({});
    const [manualOptionsLoading, setManualOptionsLoading] = useState(false);
    const [manualOptionsPlanId, setManualOptionsPlanId] = useState(null);
    const [manualVariantKey, setManualVariantKey] = useState('');
    const [manualCourseId, setManualCourseId] = useState('');
    const [manualDay, setManualDay] = useState(dayOptions[0]);
    const [manualStartTime, setManualStartTime] = useState('08:00');
    const [manualDuration, setManualDuration] = useState(60);
    const [manualRoomId, setManualRoomId] = useState('');
    const [manualEntrySaving, setManualEntrySaving] = useState(false);
    const [manualEntryStatus, setManualEntryStatus] = useState('');

    useEffect(() => {
        if (!isGenerating || generationStartedAtRef.current == null) return undefined;
        const updateElapsed = () => {
            setGenerationElapsedSeconds((performance.now() - generationStartedAtRef.current) / 1000);
        };
        updateElapsed();
        const intervalId = window.setInterval(updateElapsed, 100);
        return () => window.clearInterval(intervalId);
    }, [isGenerating]);

    useEffect(() => {
        const fetchOptions = async () => {
            try {
                setLoading(true);
                const res = await apiFetch('/planista/options');
                if (!res.ok) {
                    throw new Error('Nie udało się załadować opcji generatora.');
                }
                const data = await res.json();
                setOptions(data);
            } catch (err) {
                setError(err.message || 'Nie udało się załadować opcji generatora.');
            } finally {
                setLoading(false);
            }
        };

        fetchOptions();
    }, []);

    const generationVariants = useMemo(
        () => Object.entries(generationResult?.results || {}).map(([key, value]) => ({ key, ...value })),
        [generationResult],
    );

    useEffect(() => {
        const variants = generationVariants;
        if (!generationResult?.metadata?.id_plan || variants.length === 0) {
            return undefined;
        }
        if (String(manualOptionsPlanId) === String(generationResult.metadata.id_plan)) return undefined;

        let cancelled = false;
        Promise.resolve().then(() => {
            if (cancelled) return [];
            setManualOptionsLoading(true);
            return Promise.all(variants.map(async ({ key }) => {
                const { semester, studyMode, specialization } = parseGenerationVariantKey(key);
                const query = new URLSearchParams({ semester, studyMode });
                if (specialization && specialization !== 'Ogólne') query.set('specialization', specialization);
                const result = await apiFetch(`/plan/manual/options?${query.toString()}`);
                return [key, result];
            }));
        }).then((optionsByVariant) => {
            if (cancelled) return;
            setManualOptionsByVariant(Object.fromEntries(optionsByVariant));
            setManualOptionsPlanId(generationResult.metadata.id_plan);
            const firstUnscheduled = variants.find((variant) => variant.unscheduled?.length > 0);
            setManualVariantKey((current) => variants.some((variant) => variant.key === current)
                ? current
                : (firstUnscheduled?.key || variants[0].key));
        }).catch((err) => {
            if (!cancelled) setError(err.message || 'Nie udało się pobrać katalogu zajęć do uzupełnienia planu.');
        }).finally(() => {
            if (!cancelled) setManualOptionsLoading(false);
        });

        return () => { cancelled = true; };
    }, [generationResult?.metadata?.id_plan, generationVariants, manualOptionsPlanId]);

    const handleGenerate = async () => {
        if (selectedSemesters.length === 0) {
            setError('Wybierz co najmniej jeden semestr do zaplanowania.');
            return;
        }

        setIsGenerating(true);
        const progressId = createGenerationId();
        setGenerationProgressId(progressId);
        generationStartedAtRef.current = performance.now();
        setGenerationElapsedSeconds(0);
        setError('');
        setGenerationResult(null);
        setManualOptionsByVariant({});
        setManualOptionsPlanId(null);
        setManualOptionsLoading(false);
        setManualEntryStatus('');

        try {
            const res = await apiFetch('/planista/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    selectedSemesters: selectedSemesters.map((item) => item.value),
                    opis: planDescription,
                    algorithm,
                    maxTimeSeconds: 50,
                    progressId,
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Wystąpił błąd podczas generowania planu.');
            }
            setGenerationResult(data);
            setActiveTab('plan');
        } catch (err) {
            setError(err.message || 'Wystąpił błąd podczas generowania planu.');
        } finally {
            if (generationStartedAtRef.current != null) {
                setGenerationElapsedSeconds((performance.now() - generationStartedAtRef.current) / 1000);
            }
            setIsGenerating(false);
        }
    };

    const handleSemesterChange = (event) => {
        const selectedValues = Array.from(event.target.selectedOptions, (option) => option.value);
        const selected = options.semesterOptions.filter((opt) => selectedValues.includes(opt.value));
        setSelectedSemesters(selected);
    };

    const { allScheduled, allUnscheduled, isResultEmpty } = useMemo(
        () => getGenerationPlanCollections(generationResult),
        [generationResult],
    );
    const currentManualVariant = generationVariants.find((variant) => variant.key === manualVariantKey);
    const manualOptions = manualOptionsByVariant[manualVariantKey] || { courses: [], roomOptions: [] };
    const currentUnscheduledIds = new Set((currentManualVariant?.unscheduled || [])
        .map(getUnscheduledCourseId)
        .filter((id) => id != null)
        .map(String));
    const availableManualCourses = (manualOptions.courses || []).filter((course) => (
        currentUnscheduledIds.has(String(course.courseId))
    ));
    const winterVariants = generationVariants.filter((variant) => Number(variant.key.split('|')[0]) % 2 === 1);
    const winterCourses = [...new Map(winterVariants.flatMap((variant) => (
        manualOptionsByVariant[variant.key]?.courses || []
    )).map((course) => [String(course.courseId), course])).values()];
    const winterEntries = [...new Map(winterVariants.flatMap((variant) => (
        (variant.plan || []).map((entry) => [String(entry.sourceId ?? entry.courseId), entry])
    ))).values()];
    const manualPlanHours = calculateManualPlanHours({
        courses: winterCourses,
        entries: winterEntries,
        semester: [...new Set(winterVariants.map((variant) => variant.key.split('|')[0]))].join('|'),
    });

    const handleAddUnscheduledEntry = async (event) => {
        event.preventDefault();
        if (!generationResult?.metadata?.id_plan || !manualVariantKey || !manualCourseId) return;
        setManualEntrySaving(true);
        setManualEntryStatus('');
        try {
            const response = await apiFetch(`/plan/${generationResult.metadata.id_plan}/manual-entry`, {
                method: 'POST',
                body: JSON.stringify({
                    courseId: Number(manualCourseId),
                    day: manualDay,
                    startTime: manualStartTime,
                    duration: Number(manualDuration),
                    roomId: manualRoomId || null,
                    planKey: manualVariantKey,
                }),
            });
            setGenerationResult((current) => {
                if (!current) return current;
                const nextResults = Object.fromEntries(Object.entries(current.results || {}).map(([key, variant]) => {
                    const isScheduledInVariant = key === manualVariantKey
                        || (variant.unscheduled || []).some((item) => (
                            isUnscheduledCourse(item, manualCourseId)
                        ));
                    if (!isScheduledInVariant) return [key, variant];
                    const alreadyScheduled = (variant.plan || []).some((entry) => (
                        String(entry.sourceId ?? entry.courseId) === String(manualCourseId)
                    ));
                    const remainingUnscheduled = (variant.unscheduled || []).filter((item) => (
                        !isUnscheduledCourse(item, manualCourseId)
                    ));
                    const savedStats = response.statsByVariant?.[key]
                        || response.hardStatsByVariant?.[key]
                        || variant.stats;
                    return [key, {
                        ...variant,
                        plan: alreadyScheduled ? variant.plan : [...(variant.plan || []), response.entry],
                        unscheduled: remainingUnscheduled,
                        stats: savedStats,
                    }];
                }));
                const updatedVariantCount = response.updatedVariantCount || 1;
                return {
                    ...current,
                    results: nextResults,
                    unscheduled: (current.unscheduled || []).filter((item) => (
                        !isUnscheduledCourse(item, manualCourseId)
                    )),
                    statistics: current.statistics ? {
                        ...current.statistics,
                        scheduledCount: current.statistics.scheduledCount + updatedVariantCount,
                        unscheduledCount: Math.max(0, current.statistics.unscheduledCount - updatedVariantCount),
                    } : current.statistics,
                };
            });
            setManualEntryStatus(`Dodano „${response.entry.name}” do planu i oznaczono jako zaplanowane.`);
            setManualCourseId('');
        } catch (err) {
            setManualEntryStatus(err.message || 'Nie udało się dodać zajęć do planu.');
        } finally {
            setManualEntrySaving(false);
        }
    };

    return (
        <div className="student-menu-page plan-viewer-page">
            <div className="student-plan-card">
                <PlannerWorkspaceSwitch activeView="planGeneration" onOpenView={onOpenView} />
                <div className="plan-header">
                    {typeof onBack === 'function' && (
                        <button
                            type="button"
                            className="card-back-button"
                            style={{ width: 'auto', marginBottom: '0.75rem' }}
                            onClick={onBack}
                        >
                            ← Wróć do menu
                        </button>
                    )}
                    <h2>Generator planu zajęć</h2>
                </div>

                {error && <p className="error-message">{error}</p>}

                <div className="admin-student-form">
                    <label>
                        Opis planu (opcjonalnie)
                        <input
                            type="text"
                            value={planDescription}
                            onChange={(event) => setPlanDescription(event.target.value)}
                            placeholder="np. Plan na semestr zimowy 2026/2027"
                            disabled={isGenerating}
                        />
                    </label>

                    <label>
                        Wybierz semestry do zaplanowania
                        {loading ? (
                            <p>Ładowanie semestrów...</p>
                        ) : (
                            <select
                                multiple
                                value={selectedSemesters.map((item) => item.value)}
                                onChange={handleSemesterChange}
                                style={{ height: '200px' }}
                                disabled={isGenerating}
                            >
                                {options.semesterOptions.map((opt) => (
                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                ))}
                            </select>
                        )}
                    </label>

                    <label>
                        Algorytm generowania
                        <select
                            value={algorithm}
                            onChange={(event) => setAlgorithm(event.target.value)}
                            disabled={isGenerating}
                        >
                            <option value="heuristic">Heurystyczny</option>
                            <option value="cp-sat">Optymalizacyjny (CP-SAT)</option>
                        </select>
                    </label>

                    <div className="admin-form-actions">
                        <button type="button" onClick={handleGenerate} disabled={isGenerating || loading || selectedSemesters.length === 0}>
                            {isGenerating ? 'Generowanie...' : 'Generuj plan'}
                        </button>
                    </div>
                </div>

                {isGenerating && (
                    <GenerationProgress
                        progress={generationProgress || { stage: 'loading' }}
                        elapsedSeconds={generationElapsedSeconds}
                    />
                )}

                {generationResult && (
                    <div className="generation-results">
                        <h3>Wyniki generowania</h3>
                        {generationResult.statistics?.generationTimeMs != null && (
                            <p>
                                <strong>Czas generowania:</strong>
                                {' '}{(Number(generationResult.statistics.generationTimeMs) / 1000).toFixed(2)} s
                            </p>
                        )}

                        {generationResult.metadata && (
                            <div className="plan-metadata" style={{ marginBottom: '20px', padding: '10px', background: '#f0f0f0', border: '1px solid #ddd' }}>
                                <p><strong>ID planu:</strong> {generationResult.metadata.id_plan}</p>
                                <p><strong>Opis:</strong> {generationResult.metadata.opis || 'Brak'}</p>
                                <p><strong>Data utworzenia:</strong> {new Date(generationResult.metadata.data_utworzenia).toLocaleString('pl-PL')}</p>
                            </div>
                        )}

                        <>
                            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
                                <button type="button" className="card-back-button" onClick={() => setActiveTab('plan')} style={{ width: 'auto', ...(activeTab !== 'plan' && { background: '#f0f0f0', color: '#333', boxShadow: 'none' }) }}>Zaplanowane ({allScheduled.length})</button>
                                <button type="button" className="card-back-button" onClick={() => setActiveTab('unscheduled')} style={{ width: 'auto', ...(activeTab !== 'unscheduled' && { background: '#f0f0f0', color: '#333', boxShadow: 'none' }) }}>Uzupełnij plan · niezaplanowane ({allUnscheduled.length})</button>
                            </div>

                            {activeTab === 'plan' && (isResultEmpty && !generationResult.statistics ? (
                                <div className="empty-state" style={{ marginTop: '1rem' }}>
                                    <p>Generator nie umieścił żadnych zajęć w planie.</p>
                                    <p>Sprawdź konfigurację semestrów, dostępność sal i wykładowców.</p>
                                </div>
                            ) : generationResult.statistics ? (
                                <PlanViewer
                                    plansData={generationResult}
                                    generationStatistics={generationResult.statistics}
                                />
                            ) : allScheduled.length > 0 ? <PlanViewer plansData={generationResult} /> : <p>Brak zaplanowanych zajęć.</p>)}

                                {activeTab === 'unscheduled' && (
                                    <div className="unscheduled-list">
                                        {allUnscheduled.length > 0 && generationResult.metadata?.id_plan && (
                                            <form className="manual-entry-form" onSubmit={handleAddUnscheduledEntry}>
                                                <div className="manual-entry-form-heading">
                                                    <div>
                                                        <strong>Uzupełnij plan ręcznie</strong>
                                                        <span>Wybierz niezaplanowane zajęcia z katalogu i dodaj je do planu.</span>
                                                    </div>
                                                    <span>{manualOptionsLoading ? 'Ładowanie katalogu...' : `${availableManualCourses.length} niezaplanowanych pozycji`}</span>
                                                </div>
                                                <label>
                                                    Wariant planu
                                                    <select
                                                        value={manualVariantKey}
                                                        onChange={(event) => {
                                                            setManualVariantKey(event.target.value);
                                                            setManualCourseId('');
                                                            setManualRoomId('');
                                                        }}
                                                        disabled={manualEntrySaving || manualOptionsLoading}
                                                    >
                                                        {generationVariants.map((variant) => (
                                                            <option key={variant.key} value={variant.key}>
                                                                {variant.key.replace('|', ' · ').replace('|', ' · ')}
                                                                {variant.unscheduled?.length ? ` (${variant.unscheduled.length} niezaplanowanych)` : ''}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                                <label>
                                                    Zajęcia
                                                    <select
                                                        value={manualCourseId}
                                                        onChange={(event) => {
                                                            const course = availableManualCourses.find((item) => String(item.courseId) === event.target.value);
                                                            setManualCourseId(event.target.value);
                                                            if (course) setManualDuration(Number(course.duration) || 60);
                                                        }}
                                                        required
                                                        disabled={manualEntrySaving || manualOptionsLoading || availableManualCourses.length === 0}
                                                    >
                                                        <option value="">Wybierz niezaplanowane zajęcia</option>
                                                        {availableManualCourses.map((course) => (
                                                            <option key={course.courseId} value={course.courseId}>
                                                                {course.name} · {course.type || 'Zajęcia'} · {course.duration} min{course.lecturer ? ` · ${course.lecturer}` : ''}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                                <label>
                                                    Dzień
                                                    <select value={manualDay} onChange={(event) => setManualDay(event.target.value)}>
                                                        {dayOptions.map((day) => <option key={day} value={day}>{day}</option>)}
                                                    </select>
                                                </label>
                                                <label>
                                                    Godzina rozpoczęcia
                                                    <select value={manualStartTime} onChange={(event) => setManualStartTime(event.target.value)}>
                                                        {Array.from({ length: 56 }, (_, index) => 8 * 60 + index * 15)
                                                            .filter((minutes) => minutes < 21 * 60 && minutes + Number(manualDuration) <= 22 * 60)
                                                            .map((minutes) => {
                                                                const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
                                                                return <option key={time} value={time}>{time}</option>;
                                                            })}
                                                    </select>
                                                </label>
                                                <label>
                                                    Czas trwania
                                                    <select value={manualDuration} onChange={(event) => setManualDuration(Number(event.target.value))}>
                                                        {[...new Set([Number(manualDuration), 45, 60, 75, 90, 105, 120, 150, 180])]
                                                            .sort((left, right) => left - right)
                                                            .map((duration) => <option key={duration} value={duration}>{duration} min</option>)}
                                                    </select>
                                                </label>
                                                <label>
                                                    Sala
                                                    <select value={manualRoomId} onChange={(event) => setManualRoomId(event.target.value)}>
                                                        <option value="">Bez przypisanej sali</option>
                                                        {(manualOptions.roomOptions || []).map((room) => (
                                                            <option key={room.value} value={room.value}>{room.label}</option>
                                                        ))}
                                                    </select>
                                                </label>
                                                <button type="submit" disabled={manualEntrySaving || manualOptionsLoading || !manualCourseId}>
                                                    {manualEntrySaving ? 'Dodawanie...' : 'Dodaj do planu'}
                                                </button>
                                                {manualEntryStatus && <p className="plan-edit-status" role="status">{manualEntryStatus}</p>}
                                            </form>
                                        )}
                                        {allUnscheduled.length > 0 ? (
                                            <ul className="groups-list">
                                                {allUnscheduled.map((item, index) => (
                                                    <li key={`${item.id || `${item.name}-${item.group}`}-${index}`} className="group-item">
                                                        <strong>{item.name} ({item.type})</strong>
                                                        <span>Grupa: {item.group}, Wykładowca: {item.lecturer}</span>
                                                        <span>Powód: {item.reason || 'Brak dostępnych terminów lub sal.'}</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : (
                                            <p>Wszystkie zajęcia zostały pomyślnie zaplanowane.</p>
                                        )}
                                        {generationVariants.some((variant) => (variant.plan || []).some((entry) => entry.manuallyAdded)) && (
                                            <div className="stats-container" aria-label="Zajęcia niezaplanowane przez generator, dodane ręcznie">
                                                <h4>Zaznaczone jako zaplanowane ręcznie</h4>
                                                <ul className="groups-list">
                                                    {generationVariants.flatMap((variant) => (variant.plan || [])
                                                        .filter((entry) => entry.manuallyAdded)
                                                        .map((entry) => (
                                                            <li key={`${variant.key}-${entry.planEntryId || entry.courseId}`} className="group-item">
                                                                <label>
                                                                    <input type="checkbox" checked readOnly />
                                                                    <strong>{entry.name || 'Zajęcia'}</strong>
                                                                </label>
                                                                <span>{variant.key.replace('|', ' · ').replace('|', ' · ')} · {entry.day}, {entry.time}</span>
                                                            </li>
                                                        )))}
                                                </ul>
                                            </div>
                                        )}
                                    </div>
                                )}

                            </>
                        {manualPlanHours && (
                            <section className="stats-container manual-plan-hours-details">
                                <h4>Walidacja zaplanowanych godzin w semestrze zimowym</h4>
                                <p>
                                    {manualPlanHours.fulfilledPercent == null
                                        ? 'Brak danych o wymaganym wymiarze godzin w katalogu zajęć.'
                                        : `Zaplanowano ${manualPlanHours.actualScheduledHours} z ${manualPlanHours.requiredHours} wymaganych godzin (${manualPlanHours.fulfilledPercent}%).`}
                                </p>
                                <div className="admin-table-wrapper manual-plan-hours-table-wrapper">
                                    <table className="admin-table manual-plan-hours-table">
                                        <thead>
                                            <tr>
                                                <th scope="col">Przedmiot</th>
                                                <th scope="col">Wykłady wymagane</th>
                                                <th scope="col">Zajęcia praktyczne wymagane</th>
                                                <th scope="col">Wymagane łącznie</th>
                                                <th scope="col">Wykłady zaplanowane</th>
                                                <th scope="col">Zajęcia praktyczne zaplanowane</th>
                                                <th scope="col">Łącznie zaplanowane</th>
                                                <th scope="col">Brakujące godziny</th>
                                                <th scope="col">Status</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {manualPlanHours.subjects.map((subject) => {
                                                const missingHours = subject.requiredHours == null
                                                    ? null
                                                    : Math.max(0, subject.requiredHours - subject.actualScheduledHours);
                                                const excessHours = subject.requiredHours == null
                                                    ? null
                                                    : Math.max(0, subject.actualScheduledHours - subject.requiredHours);
                                                const formatHours = (hours) => Number.isInteger(hours) ? hours : hours.toFixed(2);
                                                return (
                                                    <tr
                                                        key={subject.subjectId}
                                                        className={subject.requiredHours == null
                                                            ? 'manual-plan-hours-row--unknown'
                                                            : missingHours > 0
                                                                ? 'manual-plan-hours-row--missing'
                                                                : excessHours > 0
                                                                    ? 'manual-plan-hours-row--excess'
                                                                    : 'manual-plan-hours-row--complete'}
                                                    >
                                                        <th scope="row">{subject.name}</th>
                                                        <td>{formatHours(subject.lectureHours)}</td>
                                                        <td>{formatHours(subject.otherHours)}</td>
                                                        <td>{formatHours(subject.requiredHours)}</td>
                                                        <td>{formatHours(subject.plannedLectureHours)}</td>
                                                        <td>{formatHours(subject.plannedOtherHours)}</td>
                                                        <td>{formatHours(subject.actualScheduledHours)}</td>
                                                        <td>{missingHours == null ? '—' : formatHours(missingHours)}</td>
                                                        <td>{subject.requiredHours == null
                                                            ? 'Brak danych'
                                                            : missingHours > 0
                                                                ? 'Brakuje godzin'
                                                                : excessHours > 0
                                                                    ? 'Powyżej wymiaru'
                                                                    : 'Zgodnie z wymiarem'}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </section>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

export default PlanGeneration;
