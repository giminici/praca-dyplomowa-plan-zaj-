import { getPlanWeekLabel, normalizePlanEntries } from './planEntries.js'

const ICS_LINE_LIMIT = 75
const DEFAULT_EVENT_MINUTES = 90
const DEFAULT_WEEKS = 18
const WARSAW_TIMEZONE_ID = 'Europe/Warsaw'

const dayIndexes = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
}

const pad = (value) => String(value).padStart(2, '0')

export const escapeIcsText = (value) => String(value ?? '')
  .replace(/\\/g, '\\\\')
  .replace(/\r?\n/g, '\\n')
  .replace(/;/g, '\\;')
  .replace(/,/g, '\\,')

// RFC 5545 ogranicza linię do 75 októw; kontynuacja zaczyna się od spacji.
const foldIcsLine = (line) => {
  const encoder = new TextEncoder()
  const byteLength = (value) => encoder.encode(value).length
  if (byteLength(line) <= ICS_LINE_LIMIT) return line

  const chunks = []
  let current = ''
  let currentLimit = ICS_LINE_LIMIT
  for (const character of line) {
    if (current && byteLength(current + character) > currentLimit) {
      chunks.push(current)
      current = character
      currentLimit = ICS_LINE_LIMIT - 1
    } else {
      current += character
    }
  }
  if (current) chunks.push(current)
  return chunks.map((chunk, index) => (index === 0 ? chunk : ` ${chunk}`)).join('\r\n')
}

const parseIsoDate = (value) => {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(value || '').trim())
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

const addDays = (date, days) => {
  const result = new Date(date)
  result.setDate(result.getDate() + days)
  return result
}

const toIcsDateTime = (date, time) => (
  `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${time.replace(':', '')}00`
)

const toIcsUtcDateTime = (date) => (
  `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T`
  + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
)

const toIcsUntil = (date) => (
  `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T215959Z`
)

const timeToMinutes = (time) => {
  const match = /^(\d{2}):(\d{2})$/.exec(String(time || ''))
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

const minutesToTime = (minutes) => {
  const safeMinutes = Math.min(Math.max(0, minutes), 23 * 60 + 59)
  return `${pad(Math.floor(safeMinutes / 60))}:${pad(safeMinutes % 60)}`
}

const getFirstOccurrence = (entry, today) => {
  const startDate = parseIsoDate(entry.startDate)
  const baseDate = startDate || today
  const shift = (dayIndexes[entry.dayKey] - baseDate.getDay() + 7) % 7
  return addDays(baseDate, shift)
}

const getLastOccurrence = (entry, firstOccurrence) => {
  const endDate = parseIsoDate(entry.endDate)
  if (endDate && endDate >= firstOccurrence) return endDate
  return null
}

const getEventDuration = (entry) => {
  const startMinutes = timeToMinutes(entry.start)
  const endMinutes = timeToMinutes(entry.end)
  if (startMinutes == null) return DEFAULT_EVENT_MINUTES
  if (endMinutes == null || endMinutes <= startMinutes) return DEFAULT_EVENT_MINUTES
  return endMinutes - startMinutes
}

const hashString = (value) => {
  let hash = 0
  const text = String(value || '')
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(36)
}

const getEventLocation = (entry) => {
  if (!entry.room) return ''
  return /^sala\b/i.test(entry.room) ? entry.room : `Sala ${entry.room}`
}

const getEventDescription = (entry) => {
  const parts = []
  if (entry.type) parts.push(`Rodzaj: ${entry.type}`)
  if (entry.lecturer) parts.push(`Prowadzący: ${entry.lecturer}`)
  if (entry.group) parts.push(`Grupa: ${entry.group}`)
  const weekLabel = getPlanWeekLabel(entry)
  if (weekLabel) parts.push(weekLabel)
  if (entry.isDayOverrideCopy && entry.overrideDate) {
    parts.push(`Zajęcia przeniesione z dnia ${entry.overrideDate}`)
  }
  return parts.join('\n')
}

const buildEventLines = (entry, index, calendarKey, now) => {
  // Kopia zajęć na dzień specjalny dotyczy jednej daty, a nie całego semestru.
  const overrideDate = entry.isDayOverrideCopy ? parseIsoDate(entry.overrideDate) : null
  const firstOccurrence = overrideDate || getFirstOccurrence(entry, now)
  const lastOccurrence = overrideDate ? null : getLastOccurrence(entry, firstOccurrence)
  const startMinutes = timeToMinutes(entry.start)
  const endMinutes = startMinutes + getEventDuration(entry)
  const interval = String(entry.cycle || '').toLowerCase() === 'co_2_tygodnie' ? 2 : 1
  const recurrenceRule = overrideDate
    ? null
    : (lastOccurrence
      ? `RRULE:FREQ=WEEKLY;INTERVAL=${interval};UNTIL=${toIcsUntil(lastOccurrence)}`
      : `RRULE:FREQ=WEEKLY;INTERVAL=${interval};COUNT=${DEFAULT_WEEKS}`)
  const summary = entry.type ? `${entry.name} (${entry.type})` : entry.name
  const description = getEventDescription(entry)
  const uidSource = `${calendarKey}|${entry.dayKey}|${entry.start}|${entry.name}|${entry.group}|${entry.lecturer}|${entry.overrideDate}|${index}`

  const lines = [
    'BEGIN:VEVENT',
    `UID:${hashString(uidSource)}-${index}@plan-zajec`,
    `DTSTAMP:${toIcsUtcDateTime(now)}`,
    `DTSTART;TZID=${WARSAW_TIMEZONE_ID}:${toIcsDateTime(firstOccurrence, entry.start)}`,
    `DTEND;TZID=${WARSAW_TIMEZONE_ID}:${toIcsDateTime(firstOccurrence, minutesToTime(endMinutes))}`,
  ]
  if (recurrenceRule) lines.push(recurrenceRule)
  lines.push(`SUMMARY:${escapeIcsText(summary)}`)
  if (entry.room) lines.push(`LOCATION:${escapeIcsText(getEventLocation(entry))}`)
  if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`)
  lines.push('END:VEVENT')
  return lines
}

const buildVTimezoneLines = () => ([
  'BEGIN:VTIMEZONE',
  `TZID:${WARSAW_TIMEZONE_ID}`,
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
])

export const buildPlanIcs = (entries, { calendarName = 'Plan zajęć', now = new Date() } = {}) => {
  const normalized = normalizePlanEntries(entries)
  if (normalized.length === 0) return ''

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plan zajec//Planista//PL',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    ...buildVTimezoneLines(),
  ]

  normalized.forEach((entry, index) => {
    lines.push(...buildEventLines(entry, index, calendarName, now))
  })

  lines.push('END:VCALENDAR')
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`
}

const sanitizeFileName = (value) => String(value || 'plan_zajec')
  .replace(/ł/g, 'l')
  .replace(/Ł/g, 'L')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-zA-Z0-9._-]+/g, '_')
  .replace(/^_+|_+$/g, '') || 'plan_zajec'

export const buildPlanFileName = (baseName) => `${sanitizeFileName(baseName).replace(/\.ics$/i, '')}.ics`

export const downloadIcsFile = (content, fileName = 'plan_zajec.ics') => {
  if (!content || typeof document === 'undefined' || typeof window === 'undefined') return

  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' })
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = buildPlanFileName(fileName)
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => window.URL.revokeObjectURL(url), 1000)
}

export const printPlan = () => {
  if (typeof window === 'undefined') return
  window.print()
}
