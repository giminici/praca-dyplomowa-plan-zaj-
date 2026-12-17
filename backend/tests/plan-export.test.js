const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTimeToMinutes,
  escapeCsvValue,
  buildPlanCsv,
  buildPlanIcs,
  foldIcsLine,
  getNextWeekdayDate,
} = require('../common/plan-export');

test('parseTimeToMinutes poprawnie parsuje i odrzuca nieprawidłowe godziny', () => {
  assert.equal(parseTimeToMinutes('08:15:00'), 495);
  assert.equal(parseTimeToMinutes('23:59'), 1439);
  assert.equal(parseTimeToMinutes('25:00'), null);
  assert.equal(parseTimeToMinutes(null), null);
});

test('escapeCsvValue cytuje wartości ze średnikiem, cudzysłowem i nową linią', () => {
  assert.equal(escapeCsvValue('Prosty tekst'), 'Prosty tekst');
  assert.equal(escapeCsvValue('a;b'), '"a;b"');
  assert.equal(escapeCsvValue('Powiedział "cześć"'), '"Powiedział ""cześć"""');
});

test('buildPlanCsv generuje nagłówek i wiersze z danymi planu', () => {
  const csv = buildPlanCsv([
    {
      day_of_week: 'Poniedzialek',
      start_time: '08:00:00',
      end_time: '09:30:00',
      przedmiot: 'Analiza matematyczna',
      typ: 'Wykład',
      wykladowca: 'Jan Kowalski',
      sala: 'A101',
      grupa_nazwa: 'Grupa 1',
    },
  ]);
  assert.ok(csv.startsWith('\uFEFFDzień;Od;Do;Przedmiot;Typ;Wykładowca;Sala;Grupa'));
  assert.ok(csv.includes('Poniedzialek;08:00;09:30;Analiza matematyczna;Wykład;Jan Kowalski;A101;Grupa 1'));
});

test('buildPlanIcs tworzy zdarzenie VEVENT z powtarzaniem tygodniowym', () => {
  const baseDate = new Date(Date.UTC(2026, 0, 7)); // środa
  const ics = buildPlanIcs([
    {
      plan_id: 5,
      zajecia_id: 10,
      day_of_week: 'Poniedzialek',
      start_time: '08:00:00',
      end_time: '09:30:00',
      przedmiot: 'Fizyka',
      typ: 'Ćwiczenia',
      wykladowca: 'Anna Nowak',
      sala: 'B12',
      grupa_nazwa: 'G2',
    },
  ], { baseDate, calendarName: 'Test plan' });

  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('BEGIN:VEVENT'));
  assert.ok(ics.includes('DTSTART:20260112T080000'));
  assert.ok(ics.includes('DTEND:20260112T093000'));
  assert.ok(ics.includes('RRULE:FREQ=WEEKLY;COUNT=16'));
  assert.ok(ics.includes('SUMMARY:Fizyka'));
  assert.ok(ics.includes('LOCATION:B12'));
});

test('foldIcsLine zawija długie linie bez utraty treści', () => {
  const longLine = `SUMMARY:${'a'.repeat(120)}`;
  const folded = foldIcsLine(longLine);
  assert.ok(folded.split('\r\n').every((line) => line.length <= 75));
  assert.equal(folded.replace(/\r\n /g, ''), longLine);
});

test('getNextWeekdayDate zwraca najbliższy dzień tygodnia włącznie z dzisiejszym', () => {
  const wednesday = new Date(Date.UTC(2026, 0, 7));
  const nextWednesday = getNextWeekdayDate('Środa', wednesday);
  assert.equal(nextWednesday.toISOString().slice(0, 10), '2026-01-07');
  const nextMonday = getNextWeekdayDate('Poniedzialek', wednesday);
  assert.equal(nextMonday.toISOString().slice(0, 10), '2026-01-12');
});
