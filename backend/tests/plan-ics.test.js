const assert = require('node:assert/strict');
const test = require('node:test');
const { buildPlanIcs } = require('../common/plan-ics');

test('buduje poprawny plik ICS z zajęć planu', () => {
  const ics = buildPlanIcs([
    {
      name: 'Programowanie',
      type: 'Wykład',
      day: 'Poniedziałek',
      time: '08:00 - 09:30',
      room: 'A-101',
      group: '1',
      lecturer: 'Jan Kowalski',
      data_rozpoczecia: '2026-10-05',
      data_zakonczenia: '2027-01-25',
    },
  ], { calendarName: 'Plan testowy', now: new Date('2026-10-01T10:00:00Z') });

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(ics, /X-WR-CALNAME:Plan testowy/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(ics, /DTSTART;TZID=Europe\/Warsaw:20261005T080000/);
  assert.match(ics, /DTEND;TZID=Europe\/Warsaw:20261005T093000/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=20270125T215959Z/);
  assert.match(ics, /SUMMARY:Programowanie \(Wykład\)/);
  assert.match(ics, /LOCATION:Sala A-101/);
  assert.match(ics, /DESCRIPTION:Rodzaj: Wykład\\nProwadzący: Jan Kowalski\\nGrupa: 1/);
});

test('plik ICS obsługuje zajęcia co dwa tygodnie i pomija niepełne wpisy', () => {
  const ics = buildPlanIcs([
    {
      name: 'Laboratorium; zaliczenie',
      day: 'Wtorek',
      time: '10:00 - 11:30',
      cykl_tygodniowy: 'co_2_tygodnie',
    },
    { name: 'Bez godziny', day: 'Wtorek' },
  ], { now: new Date('2026-10-01T10:00:00Z') });

  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(ics, /RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=18/);
  assert.match(ics, /SUMMARY:Laboratorium\\; zaliczenie/);
  assert.equal(buildPlanIcs([], {}), '');
  assert.equal(buildPlanIcs([{ name: 'Zły dzień', day: 'Poniedziałek', time: 'brak' }]), '');
});
