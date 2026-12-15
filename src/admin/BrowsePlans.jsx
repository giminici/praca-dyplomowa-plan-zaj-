import { useState, useEffect, useMemo } from 'react';
import PlanViewer from '../planist/PlanViewer.jsx';
import { apiFetch } from '../api';
import { downloadCsvReport } from './reportExport.mjs';
import '../App.css';

const reviewStatusLabels = {
    pending_review: 'w poczekalni',
    approved: 'zatwierdzony',
    revision_requested: 'cofnięty do poprawy',
};

const getReviewStatusLabel = (status) => reviewStatusLabels[status] || 'wersja robocza';

function BrowsePlans({ onBack }) {
    const [planList, setPlanList] = useState([]);
    const [selectedPlanValue, setSelectedPlanValue] = useState('');
    const [comparisonPlanValue, setComparisonPlanValue] = useState('');
    const [planData, setPlanData] = useState(null);
    const [loadedPlanValue, setLoadedPlanValue] = useState('');
    const [comparisonPlanData, setComparisonPlanData] = useState(null);
    const [loadedComparisonValue, setLoadedComparisonValue] = useState('');
    const [comparisonError, setComparisonError] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [publishedSelections, setPublishedSelections] = useState([]);
    const [publicationLoaded, setPublicationLoaded] = useState(false);
    const [publicationBusy, setPublicationBusy] = useState(false);
    const [publicationError, setPublicationError] = useState('');
    const [publicationMessage, setPublicationMessage] = useState('');
    const [reviews, setReviews] = useState([]);
    const [deletingPlan, setDeletingPlan] = useState(false);
    const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
    const [selectedPlanIds, setSelectedPlanIds] = useState([]);
    const planId = selectedPlanValue.split('|')[0];
    const planKey = selectedPlanValue.split('|').slice(1).join('|');
    const getPlanReview = (plan) => {
        const entryPlanId = Number(plan?.planId ?? String(plan?.value || '').split('|')[0]);
        const entryPlanKey = plan?.planKey ?? String(plan?.value || '').split('|').slice(1).join('|');
        return reviews.find((review) => (
            Number(review.planId) === entryPlanId && review.planKey === entryPlanKey
        ));
    };
    const selectedReview = reviews.find((review) => (
        Number(review.planId) === Number(planId) && review.planKey === planKey
    ));
    const selectedReviewStatus = selectedReview?.status || '';
    const isSelectedPlanPublished = publishedSelections.some((selection) => (
        Number(selection.planId) === Number(planId) && selection.planKey === planKey
    ));
    const planEntries = planData?.results?.[planKey]?.plan || [];
    const exportFields = [...new Set(planEntries.flatMap((entry) => Object.keys(entry || {})))]
        .filter((field) => !/(password|haslo|token|secret)/i.test(field)
            && planEntries.some((entry) => entry?.[field] != null
                && ['string', 'number', 'boolean'].includes(typeof entry[field])));
    const plansToDelete = useMemo(() => {
        const plansById = new Map();
        planList.forEach((plan) => {
            const id = Number(plan.planId ?? plan.value.split('|')[0]);
            if (!Number.isSafeInteger(id) || id < 1) return;
            const savedPlan = plansById.get(id);
            if (savedPlan) {
                savedPlan.variantCount += 1;
            } else {
                plansById.set(id, { id, label: plan.label, variantCount: 1 });
            }
        });
        return [...plansById.values()];
    }, [planList]);
    const allPlansSelected = plansToDelete.length > 0
        && selectedPlanIds.length === plansToDelete.length;

    const exportSelectedPlan = () => {
        const headers = exportFields.map((field) => ({
            day: 'Dzień',
            time: 'Godzina',
            room: 'Sala',
            lecturer: 'Wykładowca',
            subjectName: 'Przedmiot',
            type: 'Typ zajęć',
            group: 'Grupa',
        }[field] || field));
        const rows = planEntries.map((entry) => exportFields.map((field) => entry?.[field]));
        downloadCsvReport(`plan-${planId || 'zapisany'}.csv`, headers, rows);
    };

    const applyDeletedPlans = (deletedPlanIds, message) => {
        const deletedIds = new Set(deletedPlanIds.map(Number));
        const remainingPlans = planList.filter((plan) => (
            !deletedIds.has(Number(plan.planId ?? plan.value.split('|')[0]))
        ));
        const selectedPlanWasDeleted = !selectedPlanValue
            || deletedIds.has(Number(planId));
        const nextSelectedPlan = selectedPlanWasDeleted
            ? remainingPlans[0]?.value || ''
            : selectedPlanValue;
        const comparisonPlanId = Number(comparisonPlanValue.split('|')[0]);
        const comparisonPlanWasDeleted = deletedIds.has(comparisonPlanId)
            || comparisonPlanValue === nextSelectedPlan;
        const nextComparisonPlan = comparisonPlanWasDeleted
            ? remainingPlans.find((plan) => plan.value !== nextSelectedPlan)?.value || ''
            : comparisonPlanValue;

        setPlanList(remainingPlans);
        setSelectedPlanValue(nextSelectedPlan);
        setComparisonPlanValue(nextComparisonPlan);
        if (selectedPlanWasDeleted) {
            setPlanData(null);
            setLoadedPlanValue('');
        }
        if (comparisonPlanWasDeleted) {
            setComparisonPlanData(null);
            setLoadedComparisonValue('');
        }
        setPublishedSelections((selections) => (
            selections.filter((selection) => !deletedIds.has(Number(selection.planId)))
        ));
        setSelectedPlanIds([]);
        setBulkDeleteOpen(false);
        setPublicationMessage(message);
    };

    useEffect(() => {
        let active = true;
        apiFetch('/plan/list')
            .then((data) => {
                if (!active) return;
                setPlanList(data);
                if (data.length > 0) {
                    // Automatically select the first (most recent) plan
                    setSelectedPlanValue(data[0].value);
                    setComparisonPlanValue(data[1]?.value || '');
                } else {
                    setLoading(false);
                }
            })
            .catch((err) => {
                if (active) {
                    setError(err.message);
                    setLoading(false);
                }
            });
        return () => {
            active = false;
        };
    }, []);

    useEffect(() => {
        let active = true;
        apiFetch('/auth/plan-reviews')
            .then((items) => {
                if (active) setReviews(Array.isArray(items) ? items : []);
            })
            .catch((loadError) => {
                console.error('Nie udało się pobrać statusów rozpatrzenia planów:', loadError);
            });
        return () => {
            active = false;
        };
    }, []);

    useEffect(() => {
        let active = true;
        apiFetch('/auth/published-plans')
            .then((selections) => {
                if (active) {
                    setPublishedSelections(selections);
                    setPublicationLoaded(true);
                }
            })
            .catch((err) => {
                if (active) {
                    setPublicationError(err.message);
                    setPublicationLoaded(true);
                }
            });
        return () => {
            active = false;
        };
    }, []);

    const updatePublication = async (publish) => {
        if (publish && selectedReviewStatus !== 'approved') {
            const confirmed = window.confirm(
                `Wariant ma status „${getReviewStatusLabel(selectedReviewStatus)}”. Opublikowanie go udostępni go studentom, wykładowcom i gościowi bez zatwierdzenia przez dyrektora. Kontynuować?`
            );
            if (!confirmed) return;
        }
        setPublicationBusy(true);
        setPublicationError('');
        setPublicationMessage('');
        try {
            const result = await apiFetch('/auth/published-plans', {
                method: publish ? 'POST' : 'DELETE',
                body: JSON.stringify({ planId: Number(planId), planKey }),
            });
            setPublishedSelections(result.publishedSelections);
            setPublicationMessage(publish
                ? 'Wariant został opublikowany dla studentów, wykładowców, planisty i podglądu gościa.'
                : 'Publikacja wariantu została wycofana.');
        } catch (err) {
            setPublicationError(err.message);
        } finally {
            setPublicationBusy(false);
        }
    };

    const deleteSelectedPlan = async () => {
        const selectedPlan = planList.find((plan) => plan.value === selectedPlanValue);
        const confirmed = window.confirm(
            `Usunąć zapisany plan „${selectedPlan?.label || planId}”? Usunięte zostaną wszystkie jego warianty i dane raportu. Tej operacji nie można cofnąć.`
        );
        if (!confirmed) return;

        setDeletingPlan(true);
        setError('');
        setPublicationError('');
        setPublicationMessage('');
        try {
            await apiFetch(`/auth/plans/${planId}`, { method: 'DELETE' });
            applyDeletedPlans([Number(planId)], 'Usunięto zapisany plan wraz ze wszystkimi wariantami.');
            setLoading(false);
        } catch (deleteError) {
            setError(deleteError.message);
        } finally {
            setDeletingPlan(false);
        }
    };

    const deleteSelectedPlans = async () => {
        const planIds = [...selectedPlanIds];
        if (planIds.length === 0) return;
        const confirmed = window.confirm(
            `Usunąć ${planIds.length} zapisanych planów wraz ze wszystkimi ich wariantami i danymi raportów? Tej operacji nie można cofnąć.`
        );
        if (!confirmed) return;

        setDeletingPlan(true);
        setError('');
        setPublicationError('');
        setPublicationMessage('');
        try {
            const result = await apiFetch('/auth/plans/bulk', {
                method: 'DELETE',
                body: JSON.stringify({ planIds }),
            });
            applyDeletedPlans(result.deletedPlanIds, `Usunięto ${result.deletedPlanIds.length} zapisanych planów wraz z wariantami.`);
            setLoading(false);
        } catch (deleteError) {
            setError(deleteError.message);
        } finally {
            setDeletingPlan(false);
        }
    };

    // Fetch the specific plan data when a plan is selected from the dropdown
    useEffect(() => {
        if (!selectedPlanValue) {
            return undefined;
        }

        const [planId, ...planKeyParts] = selectedPlanValue.split('|');
        const planKey = planKeyParts.join('|');
        let active = true;

        const fetchPlanData = async () => {
            setLoading(true);
            setError('');
            try {
                const data = await apiFetch(`/plan/structured/${planId}?planKey=${encodeURIComponent(planKey)}`);
                const overrides = await apiFetch(`/plan/${planId}/day-overrides`);
                if (!active) return;
                // The PlanViewer component expects a payload with a `results` key.
                setPlanData({
                    results: data,
                    metadata: { id_plan: Number(planId), planKey, dayOverrides: overrides.overrides || [] },
                });
                setLoadedPlanValue(selectedPlanValue);
            } catch (err) {
                if (active) setError(err.message);
            } finally {
                if (active) setLoading(false);
            }
        };

        fetchPlanData();
        return () => {
            active = false;
        };
    }, [selectedPlanValue]);

    useEffect(() => {
        if (!comparisonPlanValue) return undefined;
        const [planId, ...planKeyParts] = comparisonPlanValue.split('|');
        const planKey = planKeyParts.join('|');
        let active = true;

        const fetchComparisonPlan = async () => {
            setComparisonError('');
            try {
                const data = await apiFetch(`/plan/structured/${planId}?planKey=${encodeURIComponent(planKey)}`);
                const overrides = await apiFetch(`/plan/${planId}/day-overrides`);
                if (!active) return;
                setComparisonPlanData({
                    results: data,
                    metadata: { id_plan: Number(planId), planKey, dayOverrides: overrides.overrides || [] },
                });
                setLoadedComparisonValue(comparisonPlanValue);
            } catch (err) {
                if (active) setComparisonError(err.message);
            }
        };

        fetchComparisonPlan();
        return () => {
            active = false;
        };
    }, [comparisonPlanValue]);

    return (
        <div className="student-menu-page plan-viewer-page">
            <div className="student-plan-card">
                <div className="plan-header">
                    <div>
                        <div className="plan-label">Administracja</div>
                        <h2>Przeglądaj zapisane plany</h2>
                    </div>
                    <button type="button" className="card-back-button" onClick={onBack}>Powrót do pulpitu</button>
                </div>

                {error && <p className="error-message">{error}</p>}

                {planList.length > 0 && (
                    <div className="form-row" style={{ alignItems: 'center', marginTop: '1rem', gap: '12px', display: 'flex', flexWrap: 'wrap' }}>
                        <label htmlFor="plan-select" style={{ marginRight: '10px', fontWeight: 'bold' }}>Wybierz plan do wyświetlenia:</label>
                        <select
                            id="plan-select"
                            value={selectedPlanValue}
                            onChange={(event) => {
                                const nextValue = event.target.value;
                                setSelectedPlanValue(nextValue);
                                if (comparisonPlanValue === nextValue) {
                                    setComparisonPlanValue(planList.find((plan) => plan.value !== nextValue)?.value || '');
                                }
                            }}
                            disabled={loading || deletingPlan}
                        >
                            {planList.map((plan) => (
                                <option key={plan.value} value={plan.value}>
                                    {plan.label} — {getReviewStatusLabel(getPlanReview(plan)?.status)}
                                </option>
                            ))}
                        </select>
                        <label htmlFor="plan-compare-select" style={{ fontWeight: 'bold' }}>Porównaj z:</label>
                        <select
                            id="plan-compare-select"
                            value={comparisonPlanValue}
                            onChange={(event) => setComparisonPlanValue(event.target.value)}
                            disabled={deletingPlan}
                        >
                            <option value="">Nie porównuj</option>
                            {planList.filter((plan) => plan.value !== selectedPlanValue).map((plan) => (
                                <option key={plan.value} value={plan.value}>{plan.label}</option>
                            ))}
                        </select>
                        {selectedPlanValue && (
                            <button type="button" className="admin-download-link" onClick={exportSelectedPlan} disabled={planEntries.length === 0}>
                                Eksportuj wybrany wariant do CSV
                            </button>
                        )}
                        {selectedPlanValue && (
                            <button
                                type="button"
                                className="admin-publication-button"
                                onClick={() => updatePublication(!isSelectedPlanPublished)}
                                disabled={publicationBusy || deletingPlan || !publicationLoaded || Boolean(publicationError) || !planKey}
                            >
                                {publicationBusy
                                    ? 'Zapisywanie…'
                                    : !publicationLoaded ? 'Sprawdzanie publikacji…'
                                        : isSelectedPlanPublished ? 'Wycofaj publikację' : 'Opublikuj dla wszystkich'}
                            </button>
                        )}
                        {selectedPlanValue && (
                            <button
                                type="button"
                                className="admin-danger-button"
                                onClick={deleteSelectedPlan}
                                disabled={deletingPlan || loading || publicationBusy}
                            >
                                {deletingPlan ? 'Usuwanie…' : 'Usuń cały zapisany plan'}
                            </button>
                        )}
                        {plansToDelete.length > 0 && (
                            <button
                                type="button"
                                className="admin-publication-button"
                                onClick={() => setBulkDeleteOpen((open) => !open)}
                                disabled={deletingPlan || loading || publicationBusy}
                            >
                                {bulkDeleteOpen ? 'Zamknij wybór planów' : 'Zaznacz plany do usunięcia'}
                            </button>
                        )}
                    </div>
                )}

                {selectedPlanValue && (
                    <p
                        className={`plan-review-status plan-review-status--${selectedReviewStatus || 'draft'}`}
                        style={{ marginTop: '0.75rem' }}
                    >
                        Status rozpatrzenia: {getReviewStatusLabel(selectedReviewStatus)}
                        {selectedReview?.comment && selectedReviewStatus === 'revision_requested'
                            ? ` — ${selectedReview.comment}`
                            : ''}
                    </p>
                )}

                {bulkDeleteOpen && plansToDelete.length > 0 && (
                    <section className="admin-bulk-delete-panel" aria-labelledby="admin-bulk-delete-heading">
                        <h3 id="admin-bulk-delete-heading">Seryjne usuwanie zapisanych planów</h3>
                        <p>Każdy wybór usuwa cały zapisany plan, wszystkie jego warianty i powiązane dane raportu.</p>
                        <div className="admin-bulk-delete-toolbar">
                            <label>
                                <input
                                    type="checkbox"
                                    checked={allPlansSelected}
                                    disabled={deletingPlan}
                                    onChange={(event) => setSelectedPlanIds(
                                        event.target.checked ? plansToDelete.map((plan) => plan.id) : []
                                    )}
                                />
                                <span>Zaznacz wszystkie plany ({plansToDelete.length})</span>
                            </label>
                            <span>{selectedPlanIds.length} zaznaczono</span>
                        </div>
                        <div className="admin-bulk-delete-list">
                            {plansToDelete.map((plan) => (
                                <label className="admin-bulk-delete-option" key={plan.id}>
                                    <input
                                        type="checkbox"
                                        checked={selectedPlanIds.includes(plan.id)}
                                        disabled={deletingPlan}
                                        onChange={(event) => setSelectedPlanIds((selected) => (
                                            event.target.checked
                                                ? [...selected, plan.id]
                                                : selected.filter((id) => id !== plan.id)
                                        ))}
                                    />
                                    <span>
                                        <span>{plan.label}</span>
                                        <small>Liczba wariantów do usunięcia: {plan.variantCount}</small>
                                    </span>
                                </label>
                            ))}
                        </div>
                        <div className="admin-bulk-delete-actions">
                            <button
                                type="button"
                                className="admin-danger-button"
                                onClick={deleteSelectedPlans}
                                disabled={deletingPlan || selectedPlanIds.length === 0}
                            >
                                {deletingPlan
                                    ? 'Usuwanie planów…'
                                    : `Usuń zaznaczone plany (${selectedPlanIds.length})`}
                            </button>
                        </div>
                    </section>
                )}

                {loading && !error && <p>Ładowanie danych...</p>}
                {comparisonError && <p className="error-message">{comparisonError}</p>}
                {publicationError && <p className="error-message" role="alert">{publicationError}</p>}
                {publicationMessage && <p className="admin-publication-status" role="status">{publicationMessage}</p>}
                {selectedPlanValue && publicationLoaded && (
                    <p className="admin-publication-status" role="status">
                        Status: {isSelectedPlanPublished ? 'opublikowany globalnie' : 'nieopublikowany'}
                    </p>
                )}
                {!loading && !error && planData && loadedPlanValue === selectedPlanValue && (
                    comparisonPlanValue && comparisonPlanValue !== selectedPlanValue
                        ? (
                            <div className="admin-plan-compare-grid">
                                <section>
                                    <h3>{planList.find((plan) => plan.value === selectedPlanValue)?.label || 'Wersja A'}</h3>
                                    <PlanViewer plansData={planData} showVariantSelector={false} />
                                </section>
                                {loadedComparisonValue === comparisonPlanValue && comparisonPlanData
                                    ? (
                                        <section>
                                            <h3>{planList.find((plan) => plan.value === comparisonPlanValue)?.label || 'Wersja B'}</h3>
                                            <PlanViewer plansData={comparisonPlanData} showVariantSelector={false} />
                                        </section>
                                    )
                                    : <p role="status">Ładowanie wersji do porównania…</p>}
                            </div>
                        )
                        : <PlanViewer plansData={planData} />
                )}
                {!loading && planList.length === 0 && !error && <p>Nie znaleziono żadnych zapisanych planów.</p>}
            </div>
        </div>
    );
}

export default BrowsePlans;