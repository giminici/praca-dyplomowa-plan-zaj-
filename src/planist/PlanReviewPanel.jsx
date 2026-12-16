import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../api'

const reviewStatusLabels = {
  pending_review: 'W poczekalni — oczekuje na rozpatrzenie',
  approved: 'Zatwierdzony — widoczny w planach',
  revision_requested: 'Cofnięty do poprawy',
}

const getReviewValue = (review) => `${review.planId}|${review.planKey}`

function PlanReviewPanel({ variants = [] }) {
  const [reviews, setReviews] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [savingValue, setSavingValue] = useState('')
  const [comment, setComment] = useState('')
  const variantsKey = variants
    .map((variant) => `${variant.planId}|${variant.planKey}`)
    .join(',')

  const loadReviews = useCallback(async () => {
    const items = await apiFetch('/auth/plan-reviews')
    return Array.isArray(items) ? items : []
  }, [])

  useEffect(() => {
    let active = true
    loadReviews()
      .then((items) => {
        if (!active) return
        setReviews(items)
        setError('')
      })
      .catch((loadError) => {
        if (!active) return
        setError(loadError.message || 'Nie udało się pobrać statusów planów.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [loadReviews, variantsKey])

  useEffect(() => {
    const refreshSilently = () => {
      loadReviews()
        .then((items) => {
          setReviews(items)
          setError('')
        })
        .catch(() => {})
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshSilently()
    }
    window.addEventListener('focus', refreshSilently)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    const intervalId = window.setInterval(refreshSilently, 30000)
    return () => {
      window.removeEventListener('focus', refreshSilently)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.clearInterval(intervalId)
    }
  }, [loadReviews])

  const reviewByValue = useMemo(() => new Map(
    reviews.map((review) => [getReviewValue(review), review])
  ), [reviews])

  const refreshReviews = async () => {
    setLoading(true)
    try {
      const items = await loadReviews()
      setReviews(items)
      setError('')
    } catch (loadError) {
      setError(loadError.message || 'Nie udało się pobrać statusów planów.')
    } finally {
      setLoading(false)
    }
  }

  const submitForReview = async (variant) => {
    const value = `${variant.planId}|${variant.planKey}`
    setSavingValue(value)
    setError('')
    setMessage('')
    try {
      const review = await apiFetch('/auth/plan-reviews', {
        method: 'POST',
        body: JSON.stringify({
          planId: Number(variant.planId),
          planKey: variant.planKey,
          status: 'pending_review',
          comment,
        }),
      })
      setReviews((current) => [
        ...current.filter((item) => getReviewValue(item) !== value),
        review,
      ])
      setMessage('Plan został przekazany do poczekalni. Będzie widoczny dla wszystkich po zatwierdzeniu.')
      setComment('')
    } catch (submitError) {
      setError(submitError.message || 'Nie udało się przekazać planu do rozpatrzenia.')
    } finally {
      setSavingValue('')
    }
  }

  if (variants.length === 0) return null

  return (
    <section className="plan-review-panel" aria-labelledby="plan-review-title">
      <div className="plan-review-panel__header">
        <div>
          <h2 id="plan-review-title">Poczekalnia planu</h2>
          <p>
            Plan trafia do studentów, wykładowców i podglądu gościa dopiero po zatwierdzeniu.
            Wersja robocza pozostaje widoczna tylko w panelu planisty.
          </p>
        </div>
        <button
          type="button"
          className="plan-review-refresh"
          onClick={() => void refreshReviews()}
          disabled={loading}
        >
          Odśwież status
        </button>
      </div>

      {loading && <p role="status">Sprawdzanie statusu planów…</p>}
      {error && <p className="form-notice form-error" role="alert">{error}</p>}
      {message && <p className="form-notice form-success" role="status">{message}</p>}

      {!loading && (
        <>
          <div className="admin-table-wrapper">
            <table className="admin-table plan-review-table">
              <thead>
                <tr>
                  <th scope="col">Wariant planu</th>
                  <th scope="col">Status</th>
                  <th scope="col">Akcja</th>
                </tr>
              </thead>
              <tbody>
                {variants.map((variant) => {
                  const value = `${variant.planId}|${variant.planKey}`
                  const review = reviewByValue.get(value)
                  const status = review?.status || ''
                  return (
                    <tr key={value}>
                      <td>{variant.label}</td>
                      <td>
                        <span className={`plan-review-status plan-review-status--${status || 'draft'}`}>
                          {reviewStatusLabels[status] || 'Wersja robocza — niewysłana'}
                        </span>
                        {review?.comment && (
                          <div className="plan-review-comment-preview">
                            <strong>Uwagi:</strong> {review.comment}
                          </div>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="plan-review-submit"
                          onClick={() => void submitForReview(variant)}
                          disabled={Boolean(savingValue)}
                        >
                          {savingValue === value
                            ? 'Przekazywanie…'
                            : status === 'pending_review'
                              ? 'Wyślij ponownie'
                              : status === 'revision_requested'
                                ? 'Przekaż ponownie do rozpatrzenia'
                                : 'Przekaż do rozpatrzenia'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <label className="plan-review-comment">
            Uwagi dla dyrektora (opcjonalnie)
            <textarea
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="np. proszę o sprawdzenie zajęć w piątek"
            />
          </label>
        </>
      )}
    </section>
  )
}

export default PlanReviewPanel
