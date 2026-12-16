import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../api'

const formatDate = (value) => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('pl-PL')
}

const formatEntry = (entry) => {
  if (!entry) return '—'
  const parts = [entry.day, entry.time, entry.name]
  if (entry.type) parts.push(`(${entry.type})`)
  if (entry.room) parts.push(`sala: ${entry.room}`)
  if (entry.group) parts.push(`grupa: ${entry.group}`)
  if (entry.lecturer) parts.push(entry.lecturer)
  return parts.filter(Boolean).join(' • ')
}

const fieldLabels = {
  name: 'Nazwa',
  type: 'Rodzaj',
  day: 'Dzień',
  time: 'Godzina',
  room: 'Sala',
  group: 'Grupa',
  lecturer: 'Prowadzący',
  courseId: 'Przedmiot',
}

function PlanVersionCompare({ planId, planKey }) {
  const [versions, setVersions] = useState([])
  const [leftId, setLeftId] = useState('')
  const [rightId, setRightId] = useState('')
  const [comparison, setComparison] = useState(null)
  const [loading, setLoading] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!planId) return undefined
    let active = true
    Promise.resolve()
      .then(() => {
        if (!active) return null
        setLoading(true)
        setComparison(null)
        setError('')
        return apiFetch(`/auth/plan-versions?planId=${encodeURIComponent(planId)}`)
      })
      .then((items) => {
        if (!active || items == null) return
        const list = Array.isArray(items) ? items : []
        setVersions(list)
        if (list.length >= 2) {
          setLeftId(String(list[1].id))
          setRightId(String(list[0].id))
        } else if (list.length === 1) {
          setLeftId(String(list[0].id))
          setRightId(String(list[0].id))
        } else {
          setLeftId('')
          setRightId('')
        }
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Nie udało się pobrać historii wersji planu.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [planId, planKey])

  const selectedLeft = useMemo(
    () => versions.find((version) => String(version.id) === String(leftId)),
    [versions, leftId]
  )
  const selectedRight = useMemo(
    () => versions.find((version) => String(version.id) === String(rightId)),
    [versions, rightId]
  )

  const compare = async () => {
    if (!leftId || !rightId) return
    setComparing(true)
    setError('')
    try {
      const query = new URLSearchParams({
        leftVersionId: String(leftId),
        rightVersionId: String(rightId),
        planKey: planKey || '',
      })
      const result = await apiFetch(`/auth/plan-versions/compare?${query}`)
      setComparison(result)
    } catch (compareError) {
      setComparison(null)
      setError(compareError.message || 'Nie udało się porównać wersji planu.')
    } finally {
      setComparing(false)
    }
  }

  return (
    <section className="plan-version-panel" aria-labelledby="plan-version-panel-title">
      <h3 id="plan-version-panel-title">Historia wersji i porównanie</h3>
      {loading && <p role="status">Ładowanie wersji planu…</p>}
      {error && <p className="form-notice form-error" role="alert">{error}</p>}
      {!loading && versions.length === 0 && !error && (
        <p className="empty-state">Brak zapisanych migawek dla tego planu.</p>
      )}
      {!loading && versions.length > 0 && (
        <>
          <div className="admin-table-wrapper">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Wersja</th>
                  <th scope="col">Data</th>
                  <th scope="col">Powód</th>
                  <th scope="col">Autor</th>
                  <th scope="col">Warianty / zajęcia</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((version) => (
                  <tr key={version.id}>
                    <td>v{version.versionNumber}</td>
                    <td>{formatDate(version.createdAt)}</td>
                    <td>{version.reason || '—'}</td>
                    <td>{version.createdBy || 'system'}</td>
                    <td>{version.variants?.length || 0} / {version.entryCount || 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="plan-version-panel__controls">
            <label>
              Wersja bazowa
              <select value={leftId} onChange={(event) => setLeftId(event.target.value)}>
                {versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    v{version.versionNumber} — {formatDate(version.createdAt)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Wersja porównywana
              <select value={rightId} onChange={(event) => setRightId(event.target.value)}>
                {versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    v{version.versionNumber} — {formatDate(version.createdAt)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void compare()}
              disabled={comparing || !leftId || !rightId}
            >
              {comparing ? 'Porównywanie…' : 'Porównaj wersje'}
            </button>
          </div>
          {selectedLeft && selectedRight && (
            <p className="admin-settings-help">
              Porównanie: v{selectedLeft.versionNumber} → v{selectedRight.versionNumber}
            </p>
          )}
        </>
      )}

      {comparison && (
        <div className="plan-version-compare-result">
          <p className="plan-version-summary">
            Dodane: <strong>{comparison.summary.added}</strong>,
            usunięte: <strong>{comparison.summary.removed}</strong>,
            zmienione: <strong>{comparison.summary.changed}</strong>
            (w tym przeniesione: <strong>{comparison.summary.moved}</strong>),
            bez zmian: <strong>{comparison.summary.unchanged}</strong>.
          </p>

          {comparison.added.length > 0 && (
            <div>
              <h4>Dodane zajęcia</h4>
              <ul className="plan-version-change-list">
                {comparison.added.map((entry, index) => (
                  <li key={`added-${index}`}>{formatEntry(entry)}</li>
                ))}
              </ul>
            </div>
          )}
          {comparison.removed.length > 0 && (
            <div>
              <h4>Usunięte zajęcia</h4>
              <ul className="plan-version-change-list">
                {comparison.removed.map((entry, index) => (
                  <li key={`removed-${index}`}>{formatEntry(entry)}</li>
                ))}
              </ul>
            </div>
          )}
          {comparison.changed.length > 0 && (
            <div>
              <h4>Zmienione zajęcia</h4>
              <div className="admin-table-wrapper">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">Zajęcia</th>
                      <th scope="col">Pole</th>
                      <th scope="col">Przed</th>
                      <th scope="col">Po</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.changed.flatMap((item, itemIndex) => item.changes.map((change, changeIndex) => (
                      <tr key={`changed-${itemIndex}-${changeIndex}`}>
                        <td>{changeIndex === 0 ? item.after?.name || item.before?.name || item.key : ''}</td>
                        <td>{fieldLabels[change.field] || change.field}</td>
                        <td>{change.before || '—'}</td>
                        <td>{change.after || '—'}</td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {comparison.summary.changed === 0
            && comparison.summary.added === 0
            && comparison.summary.removed === 0 && (
            <p className="empty-state">Brak różnic między wybranymi wersjami.</p>
          )}
        </div>
      )}
    </section>
  )
}

export default PlanVersionCompare
