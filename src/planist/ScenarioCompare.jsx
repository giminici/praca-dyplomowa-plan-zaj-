import { useState, useEffect, useCallback } from 'react';
import { apiFetch, getApiUrl } from '../api';
import '../App.css';

const formatDate = (value) => {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('pl-PL');
};

const formatEntry = (entry) => {
  const title = entry?.fullName || entry?.name || 'Zajęcia';
  const details = [entry?.type, entry?.group ? `gr. ${entry.group}` : null, entry?.lecturer, entry?.room].filter(Boolean).join(' • ');
  return `${title}${details ? ` (${details})` : ''}`;
};

function ScenarioCompare({ onBack }) {
  const [scenarios, setScenarios] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [baseId, setBaseId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [comparison, setComparison] = useState(null);
  const [comparing, setComparing] = useState(false);
  const [editDraft, setEditDraft] = useState(null);
  const [saveMessage, setSaveMessage] = useState('');

  const applyLoadedScenarios = useCallback((list) => {
    setScenarios(list);
    setBaseId((prev) => prev || (list[0] ? String(list[0].id) : ''));
    setTargetId((prev) => prev || (list[1] ? String(list[1].id) : (list[0] ? String(list[0].id) : '')));
    setEditDraft(null);
  }, []);

  const loadScenarios = useCallback(async () => {
    setError('');
    try {
      const data = await apiFetch('/plan/scenarios');
      applyLoadedScenarios(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(err.message || 'Nie udało się pobrać scenariuszy planów');
    } finally {
      setLoading(false);
    }
  }, [applyLoadedScenarios]);

  useEffect(() => {
    let active = true;
    apiFetch('/plan/scenarios')
      .then((data) => {
        if (active) applyLoadedScenarios(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Nie udało się pobrać scenariuszy planów');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyLoadedScenarios]);

  const handleCompare = async () => {
    if (!baseId || !targetId || baseId === targetId) {
      setError('Wybierz dwa różne scenariusze do porównania.');
      return;
    }
    setComparing(true);
    setError('');
    setComparison(null);
    try {
      const data = await apiFetch(`/plan/scenarios/compare?ids=${encodeURIComponent(baseId)},${encodeURIComponent(targetId)}`);
      setComparison(data);
    } catch (err) {
      setError(err.message || 'Nie udało się porównać scenariuszy');
    } finally {
      setComparing(false);
    }
  };

  const selectedBase = scenarios.find((item) => String(item.id) === String(baseId));
  const selectedTarget = scenarios.find((item) => String(item.id) === String(targetId));
  const editName = editDraft?.id === selectedBase?.id ? editDraft.name : (selectedBase?.scenarioName || '');
  const editDescription = editDraft?.id === selectedBase?.id ? editDraft.description : (selectedBase?.description || '');

  const handleSaveScenario = async () => {
    if (!baseId) return;
    setSaveMessage('');
    try {
      await apiFetch(`/plan/scenarios/${baseId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenarioName: editName, scenarioDescription: editDescription }),
      });
      setSaveMessage('Zapisano metadane scenariusza.');
      await loadScenarios();
    } catch (err) {
      setError(err.message || 'Nie udało się zapisać scenariusza');
    }
  };

  const handleBaseChange = (value) => {
    setBaseId(value);
    setEditDraft(null);
    setSaveMessage('');
  };

  return (
    <div className="student-menu-page plan-viewer-page">
      <div className="student-plan-card" style={{ maxWidth: '1200px', margin: '0 auto' }}>
        <div className="plan-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2>Scenariusze planów</h2>
            <p>Porównuj warianty planu, zmieniaj nazwy scenariuszy i eksportuj je do CSV / kalendarza.</p>
          </div>
          <button type="button" className="card-back-button" onClick={onBack}>Powrót</button>
        </div>

        {error && <p className="error-message">{error}</p>}
        {loading && <p>Ładowanie scenariuszy...</p>}

        {!loading && scenarios.length === 0 && !error && (
          <p>Brak zapisanych scenariuszy. Wygeneruj plan z nazwą scenariusza w generatorze.</p>
        )}

        {!loading && scenarios.length > 0 && (
          <>
            <section style={{ marginTop: '1rem' }}>
              <h3>Zapisane warianty</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.95rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '2px solid #e5e7eb' }}>
                      <th style={{ padding: '8px' }}>Scenariusz</th>
                      <th style={{ padding: '8px' }}>Profil</th>
                      <th style={{ padding: '8px' }}>Tryb</th>
                      <th style={{ padding: '8px' }}>Zaplanowane</th>
                      <th style={{ padding: '8px' }}>Niezaplanowane</th>
                      <th style={{ padding: '8px' }}>Data</th>
                      <th style={{ padding: '8px' }}>Eksport</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scenarios.map((scenario) => (
                      <tr key={scenario.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                        <td style={{ padding: '8px', fontWeight: scenario.id === Number(baseId) ? 700 : 400 }}>
                          #{scenario.id} {scenario.scenarioName}
                          {scenario.description ? <div style={{ fontSize: '0.85rem', color: '#666' }}>{scenario.description}</div> : null}
                        </td>
                        <td style={{ padding: '8px' }}>{scenario.optimizationProfile || 'balanced'}</td>
                        <td style={{ padding: '8px' }}>{scenario.studyMode || '-'}</td>
                        <td style={{ padding: '8px' }}>{scenario.summary?.scheduledCount ?? 0}</td>
                        <td style={{ padding: '8px' }}>{scenario.summary?.unscheduledCount ?? 0}</td>
                        <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>{formatDate(scenario.createdAt)}</td>
                        <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>
                          <a href={getApiUrl(`/plan/export/${scenario.id}/csv`)} style={{ marginRight: '8px' }}>CSV</a>
                          <a href={getApiUrl(`/plan/export/${scenario.id}/ics`)}>ICS</a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section style={{ marginTop: '1.5rem' }}>
              <h3>Porównanie dwóch scenariuszy</h3>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-end' }}>
                <label>
                  Scenariusz bazowy
                  <select value={baseId} onChange={(e) => handleBaseChange(e.target.value)} style={{ display: 'block', marginTop: '4px' }}>
                    {scenarios.map((scenario) => (
                      <option key={scenario.id} value={scenario.id}>#{scenario.id} {scenario.scenarioName}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Scenariusz porównywany
                  <select value={targetId} onChange={(e) => setTargetId(e.target.value)} style={{ display: 'block', marginTop: '4px' }}>
                    {scenarios.map((scenario) => (
                      <option key={scenario.id} value={scenario.id}>#{scenario.id} {scenario.scenarioName}</option>
                    ))}
                  </select>
                </label>
                <button type="button" onClick={handleCompare} disabled={comparing || baseId === targetId}>
                  {comparing ? 'Porównuję...' : 'Porównaj'}
                </button>
              </div>
            </section>

            {selectedBase && (
              <section style={{ marginTop: '1rem', borderTop: '1px solid #eee', paddingTop: '1rem' }}>
                <h3>Edycja wybranego scenariusza (#{selectedBase.id})</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'flex-end' }}>
                  <label>
                    Nazwa
                    <input
                      type="text"
                      value={editName}
                      maxLength={150}
                      onChange={(e) => setEditDraft({ id: selectedBase.id, name: e.target.value, description: editDescription })}
                      style={{ display: 'block', marginTop: '4px' }}
                    />
                  </label>
                  <label style={{ flex: 1, minWidth: '240px' }}>
                    Opis
                    <input
                      type="text"
                      value={editDescription}
                      onChange={(e) => setEditDraft({ id: selectedBase.id, name: editName, description: e.target.value })}
                      style={{ display: 'block', marginTop: '4px', width: '100%' }}
                    />
                  </label>
                  <button type="button" onClick={handleSaveScenario}>Zapisz nazwę i opis</button>
                </div>
                {saveMessage && <p className="success-message">{saveMessage}</p>}
              </section>
            )}

            {comparison && (
              <section style={{ marginTop: '1.5rem', borderTop: '1px solid #eee', paddingTop: '1rem' }}>
                <h3>Wynik porównania</h3>
                <p>
                  {selectedBase?.scenarioName} → {selectedTarget?.scenarioName}
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', marginBottom: '1rem' }}>
                  {[
                    { label: 'Dodane zajęcia', value: comparison.comparison.totals.added },
                    { label: 'Usunięte zajęcia', value: comparison.comparison.totals.removed },
                    { label: 'Przeniesione terminy', value: comparison.comparison.totals.moved },
                    { label: 'Zmiany sal', value: comparison.comparison.totals.roomChanged },
                    { label: 'Bez zmian', value: comparison.comparison.totals.unchanged },
                  ].map((metric) => (
                    <div key={metric.label} style={{ border: '1px solid #e5e7eb', borderRadius: '8px', padding: '10px', textAlign: 'center' }}>
                      <div style={{ fontSize: '1.4rem', fontWeight: 700 }}>{metric.value}</div>
                      <div style={{ fontSize: '0.85rem', color: '#555' }}>{metric.label}</div>
                    </div>
                  ))}
                </div>

                {Object.entries(comparison.comparison.variants || {}).map(([variantKey, diff]) => (
                  <div key={variantKey} style={{ border: '1px solid #e5e7eb', borderRadius: '8px', padding: '12px', marginBottom: '12px' }}>
                    <h4 style={{ marginTop: 0 }}>{variantKey}</h4>
                    {diff.added.length === 0 && diff.removed.length === 0 && diff.moved.length === 0 && diff.roomChanged.length === 0 ? (
                      <p style={{ color: '#555' }}>Brak różnic w tym wariancie.</p>
                    ) : (
                      <>
                        {diff.added.length > 0 && (
                          <div>
                            <strong>Dodane ({diff.added.length}):</strong>
                            <ul>
                              {diff.added.map((entry, idx) => <li key={`add-${idx}`}>{formatEntry(entry)}</li>)}
                            </ul>
                          </div>
                        )}
                        {diff.removed.length > 0 && (
                          <div>
                            <strong>Usunięte ({diff.removed.length}):</strong>
                            <ul>
                              {diff.removed.map((entry, idx) => <li key={`rem-${idx}`}>{formatEntry(entry)}</li>)}
                            </ul>
                          </div>
                        )}
                        {diff.moved.length > 0 && (
                          <div>
                            <strong>Przeniesione terminy ({diff.moved.length}):</strong>
                            <ul>
                              {diff.moved.map((item, idx) => (
                                <li key={`mov-${idx}`}>
                                  {formatEntry(item.after)}: {item.before?.day} {item.before?.time} → {item.after?.day} {item.after?.time}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {diff.roomChanged.length > 0 && (
                          <div>
                            <strong>Zmiany sal ({diff.roomChanged.length}):</strong>
                            <ul>
                              {diff.roomChanged.map((item, idx) => (
                                <li key={`room-${idx}`}>
                                  {formatEntry(item.after)}: {item.before?.room || '-'} → {item.after?.room || '-'}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default ScenarioCompare;
