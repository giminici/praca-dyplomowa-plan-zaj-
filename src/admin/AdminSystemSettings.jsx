import { useMemo, useState } from 'react'
import { apiFetch } from '../api'
import '../App.css'

const restoreConfirmation = 'PRZYWRÓĆ'

const encodeHeaderValue = (value) => {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
  return window.btoa(binary)
}

const downloadBlob = (blob, filename) => {
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => window.URL.revokeObjectURL(url), 1000)
}

const getCurrentAcademicYear = () => {
  const now = new Date()
  const startYear = now.getFullYear() - (now.getMonth() < 8 ? 1 : 0)
  return `${startYear}/${startYear + 1}`
}

const getAcademicYearDates = (academicYear) => {
  const match = /^(\d{4})\/(\d{4})$/.exec(academicYear)
  if (!match) return { academicYearStart: '', academicYearEnd: '' }
  return {
    academicYearStart: `${match[1]}-10-01`,
    academicYearEnd: `${match[2]}-09-30`,
  }
}

export default function AdminSystemSettings({
  settings,
  loading,
  saving,
  error,
  onSave,
  onBack,
}) {
  const [editedForm, setEditedForm] = useState(null)
  const [exportingFormat, setExportingFormat] = useState('')
  const [exportError, setExportError] = useState('')
  const [restoreFile, setRestoreFile] = useState(null)
  const [restoreConfirmationText, setRestoreConfirmationText] = useState('')
  const [restoringFormat, setRestoringFormat] = useState('')
  const [restoreError, setRestoreError] = useState('')
  const [restoreSuccess, setRestoreSuccess] = useState('')
  const academicYears = useMemo(() => {
    const currentStartYear = Number(getCurrentAcademicYear().slice(0, 4))
    const years = Array.from({ length: 11 }, (_, index) => {
      const startYear = currentStartYear - 5 + index
      return `${startYear}/${startYear + 1}`
    })
    if (settings.academicYear && !years.includes(settings.academicYear)) {
      years.push(settings.academicYear)
      years.sort((left, right) => Number(left.slice(0, 4)) - Number(right.slice(0, 4)))
    }
    return years
  }, [settings.academicYear])
  const selectedAcademicYear = settings.academicYear || getCurrentAcademicYear()
  const defaultDates = getAcademicYearDates(selectedAcademicYear)
  const form = editedForm || {
    academicYear: selectedAcademicYear,
    academicYearStart: settings.academicYearStart || defaultDates.academicYearStart,
    academicYearEnd: settings.academicYearEnd || defaultDates.academicYearEnd,
    sessionTimeoutMinutes: settings.sessionTimeoutMinutes || 60,
  }

  const handleSubmit = (event) => {
    event.preventDefault()
    onSave(form)
  }

  const handleBackupExport = async (format) => {
    setExportingFormat(format)
    setExportError('')
    try {
      const backup = format === 'sql'
        ? await apiFetch('/auth/settings/backup/sql', { responseType: 'blob' })
        : await apiFetch('/auth/settings/backup')
      const blob = format === 'sql'
        ? backup
        : new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
      downloadBlob(blob, `plan-zajec-backup-${new Date().toISOString().slice(0, 10)}.${format}`)
    } catch (backupError) {
      setExportError(backupError.message || 'Nie udało się przygotować kopii danych.')
    } finally {
      setExportingFormat('')
    }
  }

  const handleRestore = async (event) => {
    event.preventDefault()
    if (!restoreFile || restoreConfirmationText !== restoreConfirmation) return

    const format = restoreFile.name.toLocaleLowerCase('pl-PL').endsWith('.sql') ? 'sql' : 'json'
    setRestoringFormat(format)
    setRestoreError('')
    setRestoreSuccess('')
    try {
      let safetyBackup
      if (format === 'sql') {
        safetyBackup = await apiFetch('/auth/settings/restore/sql', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/sql',
            'X-Restore-Confirmation': encodeHeaderValue(restoreConfirmationText),
          },
          body: restoreFile,
          responseType: 'blob',
        })
      } else {
        const backup = JSON.parse(await restoreFile.text())
        safetyBackup = await apiFetch('/auth/settings/restore/json', {
          method: 'POST',
          body: JSON.stringify({ backup, confirmation: restoreConfirmationText }),
          headers: { 'Content-Type': 'application/json' },
          responseType: 'blob',
        })
      }
      downloadBlob(
        safetyBackup,
        `plan-zajec-przed-przywracaniem-${new Date().toISOString().slice(0, 10)}.sql`,
      )
      setRestoreSuccess('Dane przywrócono. Pobrana została również kopia SQL sprzed przywracania; aplikacja zostanie odświeżona.')
      window.setTimeout(() => window.location.reload(), 1500)
    } catch (restoreRequestError) {
      setRestoreError(restoreRequestError.message || 'Nie udało się przywrócić kopii danych.')
    } finally {
      setRestoringFormat('')
    }
  }

  return (
    <div className="student-plan-card admin-system-settings">
      <div className="plan-header">
        <div>
          <div className="plan-label">Administracja</div>
          <h1>Ustawienia systemu</h1>
          <p className="plan-subtitle">Wartości są wspólne dla wszystkich administratorów.</p>
        </div>
        <button type="button" className="card-back-button" onClick={onBack}>Powrót do pulpitu</button>
      </div>
      {error && <p className="form-notice form-error" role="alert">{error}</p>}
      {loading ? (
        <p role="status">Ładowanie ustawień…</p>
      ) : (
        <>
          <form className="admin-student-form" onSubmit={handleSubmit}>
            <label>
              Aktywny rok akademicki
              <select
                value={form.academicYear}
                onChange={(event) => {
                  const academicYear = event.target.value
                  setEditedForm((current) => ({
                    ...(current || form),
                    academicYear,
                    ...getAcademicYearDates(academicYear),
                  }))
                }}
                required
              >
                {academicYears.map((academicYear) => (
                  <option key={academicYear} value={academicYear}>{academicYear}</option>
                ))}
              </select>
            </label>
            <label>
              Początek roku akademickiego
              <input
                type="date"
                value={form.academicYearStart}
                onChange={(event) => setEditedForm((current) => ({
                  ...(current || form),
                  academicYearStart: event.target.value,
                }))}
                required
              />
            </label>
            <label>
              Koniec roku akademickiego
              <input
                type="date"
                value={form.academicYearEnd}
                onChange={(event) => setEditedForm((current) => ({
                  ...(current || form),
                  academicYearEnd: event.target.value,
                }))}
                required
              />
            </label>
            <label>
              Limit bezczynności sesji (minuty)
              <input
                type="number"
                min="1"
                max="1440"
                step="1"
                value={form.sessionTimeoutMinutes}
                onChange={(event) => setEditedForm((current) => ({
                  ...(current || form),
                  sessionTimeoutMinutes: event.target.value,
                }))}
                required
              />
            </label>
            <p className="admin-settings-help">
              Daty po zmianie roku są wstępnie ustawiane na 1 października i 30 września. Domyślnego semestru nie ustawia się globalnie.
            </p>
            <div className="admin-form-actions">
              <button type="submit" disabled={saving || Boolean(restoringFormat)}>
                {saving ? 'Zapisywanie…' : 'Zapisz ustawienia'}
              </button>
            </div>
          </form>

          <section className="admin-settings-backup">
            <h2>Kopia danych</h2>
            <p className="admin-settings-help">
              JSON zawiera dane aplikacji bez haseł i aktywnych sesji. Zrzut SQL obejmuje pełną strukturę i dane bazy, w tym skróty haseł; nie zawiera aktywnych sesji.
            </p>
            {exportError && <p className="form-notice form-error" role="alert">{exportError}</p>}
            <div className="admin-form-actions">
              <button
                type="button"
                onClick={() => handleBackupExport('json')}
                disabled={Boolean(exportingFormat || restoringFormat)}
              >
                {exportingFormat === 'json' ? 'Przygotowywanie kopii…' : 'Pobierz kopię danych (JSON)'}
              </button>
              <button
                type="button"
                onClick={() => handleBackupExport('sql')}
                disabled={Boolean(exportingFormat || restoringFormat)}
              >
                {exportingFormat === 'sql' ? 'Przygotowywanie kopii…' : 'Pobierz kopię danych (SQL)'}
              </button>
            </div>
          </section>

          <section className="admin-settings-backup admin-settings-restore">
            <h2>Przywracanie danych</h2>
            <p className="admin-settings-help">
              Przywrócenie zastąpi bieżące dane. Przed zmianą system automatycznie utworzy kopię SQL, którą pobierzesz po zakończeniu.
              Plik JSON przywraca dane aplikacji, ale zachowuje obecne konta i hasła; konta w archiwum muszą być zgodne z bieżącymi.
              Plik SQL odtwarza również konta i hasła.
            </p>
            {restoreError && <p className="form-notice form-error" role="alert">{restoreError}</p>}
            {restoreSuccess && <p className="form-notice form-success" role="status">{restoreSuccess}</p>}
            <form className="admin-student-form" onSubmit={handleRestore}>
              <label>
                Plik kopii zapasowej (JSON lub SQL)
                <input
                  type="file"
                  accept=".json,.sql,application/json,application/sql"
                  disabled={Boolean(restoringFormat)}
                  onChange={(event) => {
                    setRestoreFile(event.target.files?.[0] || null)
                    setRestoreError('')
                    setRestoreSuccess('')
                  }}
                  required
                />
              </label>
              <label>
                Aby potwierdzić, wpisz {restoreConfirmation}
                <input
                  type="text"
                  value={restoreConfirmationText}
                  onChange={(event) => setRestoreConfirmationText(event.target.value)}
                  autoComplete="off"
                  disabled={Boolean(restoringFormat)}
                  required
                />
              </label>
              <div className="admin-form-actions">
                <button
                  type="submit"
                  disabled={
                    Boolean(exportingFormat || restoringFormat)
                    || !restoreFile
                    || restoreConfirmationText !== restoreConfirmation
                  }
                >
                  {restoringFormat ? 'Przywracanie danych…' : 'Przywróć dane z kopii'}
                </button>
              </div>
            </form>
          </section>
        </>
      )}
    </div>
  )
}
