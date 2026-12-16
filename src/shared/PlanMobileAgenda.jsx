import { useMemo } from 'react'
import { formatRoomLabel, getPlanWeekLabel, groupPlanEntriesByDay } from './planEntries.js'

function PlanMobileAgenda({ entries }) {
  const days = useMemo(() => groupPlanEntriesByDay(entries), [entries])

  if (days.length === 0) return null

  return (
    <div className="plan-mobile-agenda" aria-label="Plan zajęć w widoku dziennym">
      {days.map((day) => (
        <section key={day.dayKey} className="plan-mobile-day">
          <h2>{day.dayLabel}</h2>
          <ul>
            {day.entries.map((entry, index) => {
              const weekLabel = getPlanWeekLabel(entry)
              const overrideLabel = entry.isDayOverrideCopy && entry.overrideDate
                ? `Dzień specjalny ${entry.overrideDate}`
                : ''
              const metaLabel = [weekLabel, overrideLabel].filter(Boolean).join(' • ')
              const details = [
                entry.type,
                formatRoomLabel(entry.room),
                entry.lecturer,
                entry.group ? `gr. ${entry.group}` : '',
              ].filter(Boolean).join(' • ')

              return (
                <li key={`${day.dayKey}-${entry.start}-${entry.name}-${index}`} className="plan-mobile-entry">
                  <div className="plan-mobile-entry-time">
                    {entry.start}
                    {entry.end ? `–${entry.end}` : ''}
                  </div>
                  <div className="plan-mobile-entry-body">
                    <div className="plan-mobile-entry-title">{entry.name}</div>
                    {details && <div className="plan-mobile-entry-details">{details}</div>}
                    {metaLabel && <div className="plan-mobile-entry-weeks">{metaLabel}</div>}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

export default PlanMobileAgenda
