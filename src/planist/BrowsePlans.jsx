import { useState, useEffect } from 'react';
import PlanViewer from './PlanViewer.jsx';
import { apiFetch } from '../api';
import '../App.css';

function BrowsePlans({ onBack }) {
    const [planList, setPlanList] = useState([]);
    const [selectedPlanValue, setSelectedPlanValue] = useState('');
    const [planData, setPlanData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const handleEntryMoved = async ({ courseId, day, startTime }) => {
        const [planId] = selectedPlanValue.split('|');
        const movedEntry = await apiFetch(`/plan/${planId}/move`, {
            method: 'PUT',
            body: JSON.stringify({ courseId, day, startTime }),
        });

        setPlanData((current) => {
            if (!current?.results) return current;
            const results = Object.fromEntries(Object.entries(current.results).map(([key, variant]) => [
                key,
                {
                    ...variant,
                    plan: (variant.plan || []).map((entry) => String(entry.courseId) === String(courseId)
                        ? { ...entry, day, time: movedEntry.time }
                        : entry),
                },
            ]));
            return { ...current, results };
        });
    };

    const handleDayOverrideAdded = async (override) => {
        const [planId] = selectedPlanValue.split('|');
        const result = await apiFetch(`/plan/${planId}/day-overrides`, {
            method: 'POST',
            body: JSON.stringify(override),
        });
        setPlanData((current) => ({
            ...current,
            metadata: {
                ...current.metadata,
                dayOverrides: [
                    ...(current.metadata?.dayOverrides || []).filter((item) => (
                        item.planKey !== result.override.planKey || item.date !== result.override.date
                    )),
                    result.override,
                ],
            },
        }));
        return result.override;
    };

    const handleDayOverrideDeleted = async (overrideId) => {
        const [planId] = selectedPlanValue.split('|');
        await apiFetch(`/plan/${planId}/day-overrides/${overrideId}`, { method: 'DELETE' });
        setPlanData((current) => ({
            ...current,
            metadata: {
                ...current.metadata,
                dayOverrides: (current.metadata?.dayOverrides || []).filter((item) => String(item.id) !== String(overrideId)),
            },
        }));
    };

    // Fetch the list of all available plans on component mount
    useEffect(() => {
        const fetchPlanList = async () => {
            setLoading(true);
            setError('');
            try {
                const data = await apiFetch('/plan/list');
                setPlanList(data);
                if (data.length > 0) {
                    // Automatically select the first (most recent) plan
                    setSelectedPlanValue(data[0].value);
                } else {
                    setLoading(false);
                }
            } catch (err) {
                setError(err.message);
                setLoading(false);
            }
        };
        fetchPlanList();
    }, []);

    const handlePlanChange = (value) => {
        setSelectedPlanValue(value);
        if (!value) {
            setPlanData(null);
            setError('');
        }
    };

    // Fetch the specific plan data when a plan is selected from the dropdown
    useEffect(() => {
        if (!selectedPlanValue) {
            return;
        }

        const [planId] = selectedPlanValue.split('|');

        const fetchPlanData = async () => {
            setLoading(true);
            setError('');
            try {
                const data = await apiFetch(`/plan/structured/${planId}`);
                const overrides = await apiFetch(`/plan/${planId}/day-overrides`);
                // The PlanViewer component expects a payload with a `results` key.
                setPlanData({ results: data, metadata: { id_plan: Number(planId), dayOverrides: overrides.overrides || [] } });
            } catch (err) {
                setError(err.message);
            } finally {
                setLoading(false);
            }
        };

        fetchPlanData();
    }, [selectedPlanValue]);

    return (
        <div className="student-menu-page plan-viewer-page">
            <div className="student-plan-card">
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
                    <h2>Przeglądaj Zapisane Plany</h2>
                </div>

                {error && <p className="error-message">{error}</p>}

                {planList.length > 0 && (
                    <div className="form-row" style={{ alignItems: 'center', marginTop: '1rem', gap: '12px', display: 'flex', flexWrap: 'wrap' }}>
                        <label htmlFor="plan-select" style={{ marginRight: '10px', fontWeight: 'bold' }}>Wybierz plan do wyświetlenia:</label>
                        <select id="plan-select" value={selectedPlanValue} onChange={(e) => handlePlanChange(e.target.value)} disabled={loading}>
                            {planList.map((plan) => (
                                <option key={plan.value} value={plan.value}>{plan.label}</option>
                            ))}
                        </select>
                    </div>
                )}

                {loading && !error && <p>Ładowanie danych...</p>}
                {!loading && !error && planData && (
                    <PlanViewer
                        plansData={planData}
                        isEditable
                        onMoveEntry={handleEntryMoved}
                        onAddDayOverride={handleDayOverrideAdded}
                        onDeleteDayOverride={handleDayOverrideDeleted}
                    />
                )}
                {!loading && planList.length === 0 && !error && <p>Nie znaleziono żadnych zapisanych planów.</p>}
            </div>
        </div>
    );
}

export default BrowsePlans;
