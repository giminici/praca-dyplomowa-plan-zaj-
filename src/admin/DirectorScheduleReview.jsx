import { useEffect, useMemo, useState } from 'react';
import PlanViewer from '../planist/PlanViewer.jsx';
import PlanVersionCompare from './PlanVersionCompare.jsx';
import { apiFetch } from '../api';
import '../App.css';

const reviewStatusLabels = {
  pending_review: 'W poczekalni — oczekuje na rozpatrzenie',
  approved: 'Zatwierdzony — widoczny w planach',
  revision_requested: 'Cofnięty do poprawy',
};

const reviewStatusPriority = {
  pending_review: 0,
  revision_requested: 1,
  '': 2,
  approved: 3,
};

const getReviewStatusLabel = (status) => reviewStatusLabels[status] || 'Wersja robocza — niewysłana';

const getPlanReview = (plan, reviews) => {
  const [, ...keyParts] = plan.value.split('|');
  const key = keyParts.join('|');
  return reviews.find((review) => (
    Number(review.planId) === Number(plan.planId) && review.planKey === key
  ));
};

function DirectorScheduleReview({ onBack }) {
  const [plans, setPlans] = useState([]);
  const [selectedPlanValue, setSelectedPlanValue] = useState('');
  const [planData, setPlanData] = useState(null);
  const [loadedPlanValue, setLoadedPlanValue] = useState('');
  const [reviews, setReviews] = useState([]);
  const [reviewHistory, setReviewHistory] = useState([]);
  const [historyError, setHistoryError] = useState('');
  const [comment, setComment] = useState('');
  const [isReturningForRevision, setIsReturningForRevision] = useState(false);
  const [loadingPlans, setLoadingPlans] = useState(true);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [savingReview, setSavingReview] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showAllPlans, setShowAllPlans] = useState(false);

  const [planId, ...planKeyParts] = selectedPlanValue.split('|');
  const planKey = planKeyParts.join('|');
  const selectedReview = useMemo(() => reviews.find((review) => (
    Number(review.planId) === Number(planId) && review.planKey === planKey
  )), [reviews, planId, planKey]);

  const sortedPlans = useMemo(() => [...plans].sort((left, right) => {
    const leftStatus = getPlanReview(left, reviews)?.status || '';
    const rightStatus = getPlanReview(right, reviews)?.status || '';
    return (reviewStatusPriority[leftStatus] ?? 2) - (reviewStatusPriority[rightStatus] ?? 2);
  }), [plans, reviews]);

  const pendingReviewCount = useMemo(() => plans.filter((plan) => (
    getPlanReview(plan, reviews)?.status === 'pending_review'
  )).length, [plans, reviews]);

  const queuePlans = useMemo(() => sortedPlans.filter((plan) => {
    const status = getPlanReview(plan, reviews)?.status || '';
    return status === 'pending_review' || status === 'revision_requested';
  }), [sortedPlans, reviews]);
  const visiblePlans = showAllPlans ? sortedPlans : queuePlans;

  useEffect(() => {
    let active = true;
    Promise.all([apiFetch('/plan/list'), apiFetch('/auth/plan-reviews')])
      .then(([planList, planReviews]) => {
        if (!active) return;
        setPlans(planList);
        setReviews(planReviews);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Nie udało się pobrać harmonogramów.');
      })
      .finally(() => {
        if (active) setLoadingPlans(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedPlanValue) return undefined;

    const [selectedId, ...keyParts] = selectedPlanValue.split('|');
    const selectedKey = keyParts.join('|');
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setReviewHistory([]);
      setHistoryError('');
    });
    const historyQuery = new URLSearchParams({
      planId: String(selectedId),
      planKey: selectedKey,
    });
    apiFetch(`/auth/plan-reviews/history?${historyQuery}`)
      .then((items) => {
        if (active) setReviewHistory(Array.isArray(items) ? items : []);
      })
      .catch((loadError) => {
        if (active) setHistoryError(loadError.message || 'Nie udało się pobrać historii decyzji.');
      });
    apiFetch(`/plan/structured/${selectedId}?planKey=${encodeURIComponent(selectedKey)}`)
      .then(async (data) => {
        const overrides = await apiFetch(`/plan/${selectedId}/day-overrides`);
        if (!active) return;
        setPlanData({
          results: data,
          metadata: {
            id_plan: Number(selectedId),
            planKey: selectedKey,
            dayOverrides: overrides.overrides || [],
          },
        });
        setLoadedPlanValue(selectedPlanValue);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Nie udało się pobrać wybranego harmonogramu.');
      })
      .finally(() => {
        if (active) setLoadingPlan(false);
      });
    return () => {
      active = false;
    };
  }, [selectedPlanValue]);

  const saveReview = async (status) => {
    setSavingReview(true);
    setError('');
    setMessage('');
    try {
      const review = await apiFetch('/auth/plan-reviews', {
        method: 'POST',
        body: JSON.stringify({ planId: Number(planId), planKey, status, comment }),
      });
      setReviews((current) => [
        ...current.filter((item) => (
          Number(item.planId) !== Number(review.planId) || item.planKey !== review.planKey
        )),
        review,
      ]);
      setMessage(status === 'approved'
        ? 'Harmonogram został zatwierdzony.'
        : 'Harmonogram został cofnięty do poprawy.');
      setComment('');
      setIsReturningForRevision(false);
      const historyQuery = new URLSearchParams({
        planId: String(planId),
        planKey,
      });
      apiFetch(`/auth/plan-reviews/history?${historyQuery}`)
        .then((items) => setReviewHistory(Array.isArray(items) ? items : []))
        .catch(() => {});
    } catch (saveError) {
      setError(saveError.message || 'Nie udało się zapisać decyzji.');
    } finally {
      setSavingReview(false);
    }
  };

  const currentStatus = getReviewStatusLabel(selectedReview?.status);

  const formatCreatedDate = (date) => {
    if (!date) return 'Data niedostępna';
    const parsedDate = new Date(date);
    return Number.isNaN(parsedDate.getTime())
      ? 'Data niedostępna'
      : parsedDate.toLocaleString('pl-PL');
  };

  const handlePreviewPlan = (planValue) => {
    setSelectedPlanValue(planValue);
    if (planValue !== selectedPlanValue) {
      setPlanData(null);
      setLoadedPlanValue('');
      setLoadingPlan(Boolean(planValue));
      setError('');
    }
    setComment('');
    setIsReturningForRevision(false);
    setMessage('');
  };

  return (
    <div className="student-menu-page plan-viewer-page">
      <section className="student-plan-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">Panel zatwierdzania planów</div>
            <h1>Przegląd i zatwierdzanie harmonogramów</h1>
            <p className="plan-subtitle">Wybierz wariant, aby go podejrzeć, zatwierdzić lub zwrócić do poprawy.</p>
          </div>
          <button type="button" className="card-back-button" onClick={onBack}>Powrót do pulpitu</button>
        </div>

        {error && <p className="form-notice form-error" role="alert">{error}</p>}
        {message && <p className="admin-publication-status" role="status">{message}</p>}

        {loadingPlans ? (
          <p role="status">Ładowanie harmonogramów…</p>
        ) : plans.length === 0 ? (
          <p>Nie znaleziono zapisanych harmonogramów.</p>
        ) : (
          <>
            <section aria-labelledby="director-schedule-list-title">
              <h2 id="director-schedule-list-title">Lista harmonogramów</h2>
              {pendingReviewCount > 0 && (
                <p className="plan-review-queue-summary" role="status">
                  Do rozpatrzenia: {pendingReviewCount}
                  {pendingReviewCount === 1 ? ' harmonogram' : ' harmonogramów'} w poczekalni.
                </p>
              )}
              <div className="admin-form-actions" style={{ marginBottom: '0.75rem' }}>
                <button
                  type="button"
                  className={showAllPlans ? 'admin-secondary-button' : ''}
                  aria-pressed={!showAllPlans}
                  onClick={() => setShowAllPlans(false)}
                >
                  Do rozpatrzenia ({queuePlans.length})
                </button>
                <button
                  type="button"
                  className={showAllPlans ? '' : 'admin-secondary-button'}
                  aria-pressed={showAllPlans}
                  onClick={() => setShowAllPlans(true)}
                >
                  Wszystkie warianty ({sortedPlans.length})
                </button>
              </div>
              {visiblePlans.length === 0 ? (
                <p className="empty-state">
                  {showAllPlans
                    ? 'Nie znaleziono zapisanych harmonogramów.'
                    : 'Brak harmonogramów w poczekalni. Przełącz na „Wszystkie warianty”, aby zobaczyć wersje robocze i zatwierdzone.'}
                </p>
              ) : (
              <div className="admin-table-wrapper">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">Harmonogram</th>
                      <th scope="col">Data utworzenia</th>
                      <th scope="col">Status</th>
                      <th scope="col">Akcja</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePlans.map((plan) => {
                      const review = getPlanReview(plan, reviews);
                      return (
                        <tr key={plan.value}>
                          <td>{plan.label}</td>
                          <td>{formatCreatedDate(plan.date)}</td>
                          <td>{getReviewStatusLabel(review?.status)}</td>
                          <td>
                            <button
                              type="button"
                              onClick={() => handlePreviewPlan(plan.value)}
                              disabled={savingReview}
                            >
                              Podgląd
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </section>

            {selectedPlanValue && (
              <section className="admin-settings-backup" aria-live="polite">
                <h2>{plans.find((plan) => plan.value === selectedPlanValue)?.label || 'Podgląd harmonogramu'}</h2>
                <h2>Status: {currentStatus}</h2>
                {selectedReview?.comment && (
                  <p><strong>Uwagi:</strong> {selectedReview.comment}</p>
                )}
                {selectedReview?.status === 'pending_review' && selectedReview?.reviewedAt && (
                  <p className="admin-settings-help">
                    Zgłoszono do rozpatrzenia {formatCreatedDate(selectedReview.reviewedAt)}
                    {selectedReview.reviewedBy ? ` · ${selectedReview.reviewedBy}` : ''}
                  </p>
                )}
                {['approved', 'revision_requested'].includes(selectedReview?.status) && selectedReview?.reviewedAt && (
                  <p className="admin-settings-help">
                    Decyzja z {formatCreatedDate(selectedReview.reviewedAt)}
                    {selectedReview.reviewedBy ? ` · ${selectedReview.reviewedBy}` : ''}
                  </p>
                )}
                <section className="plan-review-history" aria-labelledby="plan-review-history-title">
                  <h3 id="plan-review-history-title">Historia decyzji</h3>
                  {historyError && <p className="form-notice form-error" role="alert">{historyError}</p>}
                  {!historyError && reviewHistory.length === 0 && (
                    <p className="admin-settings-help">Brak zapisanych decyzji dla tego wariantu.</p>
                  )}
                  {reviewHistory.length > 0 && (
                    <ul className="plan-review-history__list">
                      {reviewHistory.map((item) => (
                        <li key={item.id}>
                          <strong>{reviewStatusLabels[item.status] || item.status}</strong>
                          {item.reviewedBy ? ` · ${item.reviewedBy}` : ''}
                          {item.reviewedAt ? ` · ${formatCreatedDate(item.reviewedAt)}` : ''}
                          {item.comment && <p>{item.comment}</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <div className="admin-form-actions">
                  <button
                    type="button"
                    onClick={() => saveReview('approved')}
                    disabled={savingReview || loadingPlan || !loadedPlanValue || loadedPlanValue !== selectedPlanValue}
                  >
                    {savingReview ? 'Zapisywanie…' : 'Zatwierdź harmonogram'}
                  </button>
                  {!isReturningForRevision ? (
                    <button
                      type="button"
                      className="admin-secondary-button"
                      onClick={() => setIsReturningForRevision(true)}
                      disabled={savingReview || loadingPlan || !loadedPlanValue || loadedPlanValue !== selectedPlanValue}
                    >
                      Cofnij do poprawy
                    </button>
                  ) : (
                    <>
                      <label>
                        Powód cofnięcia do poprawy
                        <textarea
                          value={comment}
                          onChange={(event) => setComment(event.target.value)}
                          maxLength={2000}
                          rows={3}
                          required
                          autoFocus
                          placeholder="Wpisz uwagi, które zobaczy planista"
                          disabled={savingReview}
                        />
                      </label>
                      <button
                        type="button"
                        className="admin-secondary-button"
                        onClick={() => {
                          setIsReturningForRevision(false);
                          setComment('');
                        }}
                        disabled={savingReview}
                      >
                        Anuluj
                      </button>
                      <button
                        type="button"
                        className="admin-danger-button"
                        onClick={() => saveReview('revision_requested')}
                        disabled={savingReview || !comment.trim()}
                      >
                        {savingReview ? 'Wysyłanie…' : 'Wyślij do poprawy'}
                      </button>
                    </>
                  )}
                </div>
              </section>
            )}

            {loadingPlan && <p role="status">Ładowanie harmonogramu…</p>}
            {!loadingPlan && planData && loadedPlanValue === selectedPlanValue && (
              <>
                <PlanVersionCompare planId={Number(planId)} planKey={planKey} />
                <PlanViewer plansData={planData} showVariantSelector={false} />
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}

export default DirectorScheduleReview;
