import '../App.css'

const DashboardMetric = ({ label, value, onClick }) => (
  <button type="button" className="admin-dashboard-metric" onClick={onClick}>
    <span>{label}</span>
    <strong>{value}</strong>
  </button>
)

export default function AdminDashboard({
  students,
  lecturers,
  subjects,
  classes,
  rooms,
  groups,
  pendingReviewCount = 0,
  loading,
  planError,
  academicYear,
  permissions = [],
  isMainAdministrator = false,
  isDirector = false,
  onNavigate,
  onLogout,
}) {
  const alerts = [
    {
      label: 'Zajęcia bez przypisanego wykładowcy',
      count: classes.filter((item) => !(item.lecturerId ?? item.wykladowcaId)).length,
      view: 'classes',
    },
    {
      label: 'Zajęcia bez przypisanej sali',
      count: classes.filter((item) => !(item.salaId ?? item.roomId)).length,
      view: 'classes',
    },
    {
      label: 'Przedmioty bez wykładowcy',
      count: subjects.filter((item) => !item.lecturerId).length,
      view: 'subjects',
    },
    {
      label: 'Grupy bez przypisanych studentów',
      count: groups.filter((item) => item.count === 0).length,
      view: 'groups',
    },
  ].filter((alert) => alert.count > 0 && permissions.includes(
    alert.view === 'classes' ? 'classes' : alert.view === 'subjects' ? 'subjects' : 'groups'
  ))
  const canViewDataQuality = ['classes', 'subjects', 'groups']
    .some((permission) => permissions.includes(permission))

  return (
    <div className="admin-dashboard">
      <section className="student-plan-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">
              {isMainAdministrator ? 'Panel administratora' : isDirector ? 'Panel dyrektora' : 'Panel pracownika dziekanatu'}
            </div>
            <h1>Podsumowanie</h1>
            <p className="plan-subtitle">
              {academicYear
                ? `Aktywny rok akademicki: ${academicYear}.`
                : 'Ustaw aktywny rok akademicki w ustawieniach.'}
            </p>
          </div>
        </div>
        <div className="admin-dashboard-grid">
          {permissions.includes('students') && <DashboardMetric label="Studenci" value={loading ? '…' : students.length} onClick={() => onNavigate('students')} />}
          {permissions.includes('lecturers') && <DashboardMetric label="Wykładowcy" value={loading ? '…' : lecturers.length} onClick={() => onNavigate('lecturers')} />}
          {permissions.includes('subjects') && <DashboardMetric label="Przedmioty" value={loading ? '…' : subjects.length} onClick={() => onNavigate('subjects')} />}
          {permissions.includes('classes') && <DashboardMetric label="Zajęcia" value={loading ? '…' : classes.length} onClick={() => onNavigate('classes')} />}
          {permissions.includes('rooms') && <DashboardMetric label="Sale" value={loading ? '…' : rooms.length} onClick={() => onNavigate('rooms')} />}
          {permissions.includes('groups') && <DashboardMetric label="Grupy" value={loading ? '…' : groups.length} onClick={() => onNavigate('groups')} />}
        </div>
      </section>

      {(isDirector || isMainAdministrator) && pendingReviewCount > 0 && (
        <section className="student-plan-card admin-dashboard-alerts">
          <div className="plan-header">
            <div>
              <h2>Plany do zatwierdzenia</h2>
              <p className="plan-subtitle">Warianty przekazane przez planistę czekają na decyzję.</p>
            </div>
          </div>
          <ul>
            <li>
              <span>
                <strong>{pendingReviewCount}</strong> — {pendingReviewCount === 1 ? 'harmonogram oczekuje' : 'harmonogramów oczekuje'} na rozpatrzenie w poczekalni
              </span>
              <button type="button" onClick={() => onNavigate('directorPlans')}>Przejdź do kolejki</button>
            </li>
          </ul>
        </section>
      )}

      {canViewDataQuality && (
        <section className="student-plan-card admin-dashboard-alerts">
          <div className="plan-header">
            <div>
              <h2>Kontrola danych</h2>
              <p className="plan-subtitle">Pozycje, które warto uzupełnić przed układaniem planu.</p>
            </div>
          </div>
          {planError && <p className="form-notice form-error">{planError}</p>}
          {!loading && alerts.length === 0 && (
            <p className="admin-dashboard-clear">Nie znaleziono brakujących przypisań.</p>
          )}
          {alerts.length > 0 && (
            <ul>
              {alerts.map((alert) => (
                <li key={alert.label}>
                  <span><strong>{alert.count}</strong> — {alert.label}</span>
                  <button type="button" onClick={() => onNavigate(alert.view)}>Przejdź do listy</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="student-plan-card">
        <div className="plan-header">
          <div>
            <h2>Szybkie działania</h2>
            <p className="plan-subtitle">Skróty do dostępnych funkcji.</p>
          </div>
        </div>
        <div className="admin-dashboard-actions">
          {(isDirector || isMainAdministrator) && <button type="button" onClick={() => onNavigate('directorPlans')}>Przeglądaj i zatwierdzaj harmonogramy</button>}
          {isMainAdministrator && <button type="button" onClick={() => onNavigate('settings')}>Ustawienia systemu i kopie zapasowe</button>}
          {permissions.includes('users') && <button type="button" onClick={() => onNavigate('users')}>Zarządzaj kontami</button>}
          {permissions.includes('reports') && <button type="button" onClick={() => onNavigate('reports')}>Raporty i eksport</button>}
          {permissions.includes('reports') && <button type="button" onClick={() => onNavigate('scenarios')}>Scenariusze i porównanie planów</button>}
          <button type="button" className="logout-button" onClick={onLogout}>Wyloguj</button>
        </div>
      </section>
    </div>
  )
}
