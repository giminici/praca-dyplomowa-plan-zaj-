import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPlanWeekDateRange,
  getPlanWeekNumber,
  getPolishPublicHolidays,
  isPlanEntryInAcademicPeriod,
  isPlanEntryInSessionRange,
  isPlanEntryInWeek,
  isPlanEntryOnPublicHoliday,
} from './guestPlanWeeks.js';

test('weekly classes are shown throughout their configured week range', () => {
  const entry = { tydzien_od: 2, tydzien_do: 5, cykl_tygodniowy: 'co_tydzien' };
  assert.equal(isPlanEntryInWeek(entry, 1), false);
  assert.equal(isPlanEntryInWeek(entry, 2), true);
  assert.equal(isPlanEntryInWeek(entry, 5), true);
  assert.equal(isPlanEntryInWeek(entry, 6), false);
});

test('biweekly classes alternate from their configured starting week', () => {
  const entry = { tydzien_od: 3, tydzien_do: 8, cykl_tygodniowy: 'co_2_tygodnie' };
  assert.equal(isPlanEntryInWeek(entry, 3), true);
  assert.equal(isPlanEntryInWeek(entry, 4), false);
  assert.equal(isPlanEntryInWeek(entry, 5), true);
  assert.equal(isPlanEntryInWeek(entry, 8), false);
});

test('session ranges show only matching weekdays when the class recurs during that range', () => {
  const session = { startDate: '2026-10-23', endDate: '2026-10-25' };
  assert.equal(isPlanEntryInSessionRange({ day: 'Piątek', tydzien_od: 3, tydzien_do: 3 }, session, '1'), true);
  assert.equal(isPlanEntryInSessionRange({ day: 'Niedziela', tydzien_od: 3, tydzien_do: 3 }, session, '1'), true);
  assert.equal(isPlanEntryInSessionRange({ day: 'Poniedziałek', tydzien_od: 3, tydzien_do: 3 }, session, '1'), false);
  assert.equal(isPlanEntryInSessionRange({ day: 'Piątek', tydzien_od: 4, tydzien_do: 4 }, session, '1'), false);
});

test('session ranges respect recurring biweekly classes and reject invalid ranges', () => {
  const session = { startDate: '2026-10-23', endDate: '2026-10-25' };
  assert.equal(isPlanEntryInSessionRange(
    { day: 'Sobota', tydzien_od: 2, tydzien_do: 4, cykl_tygodniowy: 'co_2_tygodnie' },
    session,
    '1',
  ), false);
  assert.equal(isPlanEntryInSessionRange(
    { day: 'Sobota', tydzien_od: 3, tydzien_do: 5, cykl_tygodniowy: 'co_2_tygodnie' },
    session,
    '1',
  ), true);
  assert.equal(isPlanEntryInSessionRange(
    { day: 'Piątek' },
    { startDate: '2026-10-25', endDate: '2026-10-23' },
    '1',
  ), false);
});

test('weekly recurrence can be described in the class comment', () => {
  assert.equal(isPlanEntryInWeek({ komentarz: 'co 2 tygodnie', tydzien_od: 4 }, 4), true);
  assert.equal(isPlanEntryInWeek({ komentarz: 'co 2 tygodnie', tydzien_od: 4 }, 5), false);
  assert.equal(isPlanEntryInWeek({ komentarz: 'przez 3 tygodnie', tydzien_od: 2 }, 4), true);
  assert.equal(isPlanEntryInWeek({ komentarz: 'przez 3 tygodnie', tydzien_od: 2 }, 5), false);
});

test('classes without a week range are repeated every week', () => {
  assert.equal(isPlanEntryInWeek({}, 1), true);
  assert.equal(isPlanEntryInWeek({}, 52), true);
  assert.equal(isPlanEntryInWeek({}, 0), false);
});

test('plan weeks are numbered from October 5, 2026', () => {
  assert.equal(getPlanWeekNumber(new Date('2026-10-04T12:00:00Z')), 1);
  assert.equal(getPlanWeekNumber(new Date('2026-10-05T00:00:00Z')), 1);
  assert.equal(getPlanWeekNumber(new Date('2026-10-11T12:00:00Z')), 1);
  assert.equal(getPlanWeekNumber(new Date('2026-10-12T00:00:00Z')), 2);
  assert.equal(getPlanWeekNumber(new Date('2026-10-16T12:00:00Z')), 2);
  assert.equal(getPlanWeekNumber(new Date('2026-12-22T12:00:00Z')), 12);
  assert.equal(getPlanWeekDateRange(1), '05.10.2026–11.10.2026');
  assert.equal(getPlanWeekDateRange(2), '12.10.2026–18.10.2026');
  assert.equal(getPlanWeekDateRange(12), '21.12.2026–27.12.2026');
});

test('Polish statutory holidays include fixed and movable dates', () => {
  const holidays2026 = getPolishPublicHolidays(2026);
  assert.equal(holidays2026.has('2026-11-11'), true);
  assert.equal(holidays2026.has('2026-12-24'), true);
  assert.equal(holidays2026.has('2026-04-06'), true);
  assert.equal(holidays2026.has('2026-06-04'), true);

  const holidays2027 = getPolishPublicHolidays(2027);
  assert.equal(holidays2027.has('2027-03-29'), true);
  assert.equal(holidays2027.has('2027-05-27'), true);
});

test('classes scheduled on a statutory holiday are hidden for that calendar week', () => {
  assert.equal(isPlanEntryOnPublicHoliday({ day: 'Środa' }, 6), true);
  assert.equal(isPlanEntryOnPublicHoliday({ day: 'Sobota' }, 6), false);
  assert.equal(isPlanEntryOnPublicHoliday({ day: 'Czwartek' }, 34), true);
  assert.equal(isPlanEntryOnPublicHoliday({ day: 'Poniedziałek' }, 1), false);
});

test('December 22 overrides can use Friday classes even though Friday is Christmas', () => {
  assert.equal(isPlanEntryOnPublicHoliday({ day: 'Piątek' }, 12), true);
  assert.equal(isPlanEntryOnPublicHoliday({ day: 'Wtorek' }, 12), false);
});

test('winter classes end on February 3, 2027 and summer classes begin on March 1', () => {
  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Poniedziałek' }, '1', 18), true);
  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Środa' }, '1', 18), true);
  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Czwartek' }, '1', 18), false);
  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Niedziela' }, '1', 22), false);

  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Piątek' }, '2', 21), false);
  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Poniedziałek' }, '2', 22), true);
  assert.equal(isPlanEntryInAcademicPeriod({ day: 'Poniedziałek' }, '1|CTS|STAC', 22), false);
});
