import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlanIcs, escapeIcsText } from './planExport.js'
import { getPlanWeekLabel, normalizePlanEntries } from './planEntries.js'

const sampleEntry = {
  day: 'poniedziałek',
  time: '08:00 - 09:30',
  name: 'Analiza matematyczna',
  type: 'Wykład',
  room: 'A101',
  lecturer: 'Jan Kowalski',
  group: '1',
  data_rozpoczecia: '2026-10-05',
  data_zakonczenia: '2027-01-25',
}

test('buildPlanIcs tworzy poprawny kalendarz z cotygodniowym wydarzeniem', () => {
  const now = new Date('2026-10-01T10:00:00Z')
  const ics = buildPlanIcs([sampleEntry], { calendarName: 'Plan testowy', now })

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'))
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
  assert.equal(ics.match(/BEGIN:VEVENT/g).length, 1)
  assert.match(ics, /DTSTART;TZID=Europe\/Warsaw:20261005T080000/)
  assert.match(ics, /DTEND;TZID=Europe\/Warsaw:20261005T093000/)
  assert.match(ics, /RRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=20270125T215959Z/)
  assert.match(ics, /SUMMARY:Analiza matematyczna \(Wykład\)/)
  assert.match(ics, /LOCATION:Sala A101/)
  assert.match(ics, /DESCRIPTION:Rodzaj: Wykład\\nProwadzący: Jan Kowalski\\nGrupa: 1/)
})

test('buildPlanIcs pomija wpisy bez dnia lub godziny', () => {
  const ics = buildPlanIcs([{ name: 'Zajęcia bez terminu' }], { now: new Date('2026-10-01T10:00:00Z') })
  assert.equal(ics, '')
})

test('buildPlanIcs obsługuje zajęcia co dwa tygodnie bez daty końcowej', () => {
  const now = new Date('2026-10-01T10:00:00Z')
  const ics = buildPlanIcs([
    { day: 'wtorek', time: '12:00 - 13:30', name: 'Fizyka', cykl_tygodniowy: 'co_2_tygodnie' },
  ], { now })

  assert.match(ics, /RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=18/)
  assert.match(ics, /DESCRIPTION:co 2 tygodnie/)
})

test('buildPlanIcs tworzy jednorazowe wydarzenie dla kopii dnia specjalnego', () => {
  const now = new Date('2026-10-01T10:00:00Z')
  const ics = buildPlanIcs([
    {
      day: 'środa',
      time: '08:00 - 09:30',
      name: 'Fizyka',
      isDayOverrideCopy: true,
      overrideDate: '2026-11-11',
      overrideSourceDay: 'Poniedziałek',
    },
  ], { now })

  assert.match(ics, /DTSTART;TZID=Europe\/Warsaw:20261111T080000/)
  assert.doesNotMatch(ics, /RRULE:FREQ=WEEKLY/)
  assert.match(ics, /przeniesione z dnia 2026-11-11/)
})

test('escapeIcsText zabezpiecza znaki specjalne formatu ICS', () => {
  assert.equal(escapeIcsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne')
})

test('normalizePlanEntries porządkuje dni, godziny i sale', () => {
  const entries = normalizePlanEntries([
    { day: 'Wtorek', time: '10:00-11:30', przedmiot: 'Fizyka', sala_id: 12, grupa_nazwa: '2' },
    { day: 'poniedziałek', time_day: '08:00 - 09:30', name: 'Matematyka' },
    { day: 'niedziela' },
  ])

  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map((entry) => entry.dayKey), ['monday', 'tuesday'])
  assert.equal(entries[0].start, '08:00')
  assert.equal(entries[0].end, '09:30')
  assert.equal(entries[1].room, 'Sala 12')
  assert.equal(entries[1].group, '2')

  // Eksport ponownie normalizuje wpisy, więc musi być idempotentny.
  const renormalized = normalizePlanEntries(entries)
  assert.equal(renormalized.length, 2)
  assert.deepEqual(renormalized.map((entry) => entry.dayKey), ['monday', 'tuesday'])
})

test('getPlanWeekLabel opisuje tygodnie i cykl co dwa tygodnie', () => {
  assert.equal(getPlanWeekLabel({ weekFrom: 3, weekTo: 15 }), 'Tydzień 3–15')
  assert.equal(getPlanWeekLabel({ weekFrom: 1, weekTo: null }), 'Tydzień 1+')
  assert.equal(getPlanWeekLabel({ cycle: 'co_2_tygodnie' }), 'co 2 tygodnie')
})
