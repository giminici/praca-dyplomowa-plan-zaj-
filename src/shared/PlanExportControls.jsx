import { useMemo, useState } from 'react'
import { normalizePlanEntries } from './planEntries.js'
import { buildPlanIcs, downloadIcsFile, printPlan } from './planExport.js'

function PlanExportControls({ entries, calendarName = 'Plan zajęć', fileName = 'plan_zajec', disabled = false }) {
  const [status, setStatus] = useState('')
  const normalizedEntries = useMemo(() => normalizePlanEntries(entries), [entries])
  const hasEntries = !disabled && normalizedEntries.length > 0

  const handleExportToCalendar = () => {
    try {
      const content = buildPlanIcs(normalizedEntries, { calendarName })
      if (!content) {
        setStatus('Brak zajęć do wyeksportowania.')
        return
      }
      downloadIcsFile(content, fileName)
      setStatus('Pobrano plik kalendarza (.ics).')
    } catch (error) {
      console.error('Nie udało się wyeksportować planu do kalendarza:', error)
      setStatus('Nie udało się utworzyć pliku kalendarza.')
    }
  }

  return (
    <div className="plan-export-controls">
      <button type="button" onClick={handleExportToCalendar} disabled={!hasEntries}>
        Dodaj do kalendarza (.ics)
      </button>
      <button type="button" onClick={printPlan} disabled={!hasEntries}>
        Drukuj / zapisz PDF
      </button>
      {status && <span className="plan-export-status" role="status">{status}</span>}
    </div>
  )
}

export default PlanExportControls
