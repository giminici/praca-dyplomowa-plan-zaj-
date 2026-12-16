export const planDayLabels = {
  monday: 'Poniedziałek',
  tuesday: 'Wtorek',
  wednesday: 'Środa',
  thursday: 'Czwartek',
  friday: 'Piątek',
  saturday: 'Sobota',
  sunday: 'Niedziela',
}

export const planWeekdayOrder = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

const dayAliases = {
  poniedziałek: 'monday',
  poniedzialek: 'monday',
  monday: 'monday',
  mon: 'monday',
  wtorek: 'tuesday',
  tuesday: 'tuesday',
  tue: 'tuesday',
  środa: 'wednesday',
  sroda: 'wednesday',
  wednesday: 'wednesday',
  wed: 'wednesday',
  czwartek: 'thursday',
  thursday: 'thursday',
  thu: 'thursday',
  piątek: 'friday',
  piatek: 'friday',
  friday: 'friday',
  fri: 'friday',
  sobota: 'saturday',
  saturday: 'saturday',
  sat: 'saturday',
  niedziela: 'sunday',
  sunday: 'sunday',
  sun: 'sunday',
}

export const normalizePlanDay = (value) => {
  if (!value) return null
  return dayAliases[String(value).trim().toLowerCase()] || null
}

const parseTimePart = (value) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || '').trim())
  if (!match) return ''
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (Number.isNaN(hours) || Number.isNaN(minutes) || hours > 23 || minutes > 59) return ''
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

const splitTimeRange = (entry) => {
  const rawTime = entry?.time || entry?.time_day
  if (rawTime) {
    const [startRaw = '', endRaw = ''] = String(rawTime).split('-')
    const start = parseTimePart(startRaw)
    const end = parseTimePart(endRaw)
    if (start) return { start, end }
  }
  return {
    start: parseTimePart(entry?.start || entry?.start_time_day),
    end: parseTimePart(entry?.end || entry?.end_time_day),
  }
}

const normalizeGroup = (value) => {
  if (Array.isArray(value)) return value.filter(Boolean).join(', ')
  return value ? String(value).trim() : ''
}

const normalizeRoom = (entry) => {
  const rawRoom = entry?.room || entry?.sala || entry?.room_name || entry?.sala_nazwa
  if (rawRoom != null && String(rawRoom).trim() !== '') {
    const room = String(rawRoom).trim()
    return /^\d+$/.test(room) ? `Sala ${room}` : room
  }
  if (entry?.sala_id != null && String(entry.sala_id).trim() !== '') {
    return `Sala ${entry.sala_id}`
  }
  return ''
}

const normalizeWeekNumber = (value) => {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isNaN(number) ? null : number
}

export const getPlanWeekLabel = (entry) => {
  const labels = []
  const weekFrom = normalizeWeekNumber(entry?.weekFrom)
  const weekTo = normalizeWeekNumber(entry?.weekTo)
  if (weekFrom != null || weekTo != null) {
    labels.push(`Tydzień ${weekFrom || 1}${weekTo ? `–${weekTo}` : '+'}`)
  }
  if (String(entry?.cycle || '').toLowerCase() === 'co_2_tygodnie') {
    labels.push('co 2 tygodnie')
  }
  return labels.join(' • ')
}

export const formatRoomLabel = (room) => {
  if (!room) return ''
  return /^sala\b/i.test(room) ? room : `s. ${room}`
}

export const normalizePlanEntry = (entry) => {
  if (!entry) return null

  const dayKey = normalizePlanDay(
    entry.day || entry.day_of_week || entry.dzien || entry.dzien_tygodnia || entry.dayKey,
  )
  const { start, end } = splitTimeRange(entry)
  if (!dayKey || !start) return null

  const rawType = entry.type || entry.typ || ''
  const lecturer = entry.lecturer || entry.prowadzacy || entry.lecturer_name || ''

  return {
    dayKey,
    dayLabel: planDayLabels[dayKey],
    start,
    end,
    name: String(entry.name || entry.przedmiot || entry.fullName || 'Zajęcia').trim(),
    type: rawType ? String(rawType).trim() : '',
    room: normalizeRoom(entry),
    lecturer: lecturer ? String(lecturer).trim() : '',
    group: normalizeGroup(entry.group || entry.grupa || entry.grupa_nazwa),
    weekFrom: normalizeWeekNumber(entry.tydzien_od ?? entry.week_from ?? entry.weekFrom),
    weekTo: normalizeWeekNumber(entry.tydzien_do ?? entry.week_to ?? entry.weekTo),
    cycle: entry.cykl_tygodniowy || entry.cycle || '',
    startDate: entry.data_rozpoczecia || entry.start_date || entry.startDate || '',
    endDate: entry.data_zakonczenia || entry.end_date || entry.endDate || '',
    isDayOverrideCopy: Boolean(entry.isDayOverrideCopy),
    overrideSourceDay: entry.overrideSourceDay || '',
    overrideDate: entry.overrideDate || '',
  }
}

const compareEntries = (left, right) => {
  const dayDifference = planWeekdayOrder.indexOf(left.dayKey) - planWeekdayOrder.indexOf(right.dayKey)
  if (dayDifference !== 0) return dayDifference
  return left.start.localeCompare(right.start)
}

export const normalizePlanEntries = (entries) => {
  if (!Array.isArray(entries)) return []
  return entries
    .map((entry) => normalizePlanEntry(entry))
    .filter(Boolean)
    .sort(compareEntries)
}

export const groupPlanEntriesByDay = (entries) => {
  const grouped = new Map()
  normalizePlanEntries(entries).forEach((entry) => {
    if (!grouped.has(entry.dayKey)) grouped.set(entry.dayKey, [])
    grouped.get(entry.dayKey).push(entry)
  })
  return planWeekdayOrder
    .filter((dayKey) => grouped.has(dayKey))
    .map((dayKey) => ({ dayKey, dayLabel: planDayLabels[dayKey], entries: grouped.get(dayKey) }))
}
