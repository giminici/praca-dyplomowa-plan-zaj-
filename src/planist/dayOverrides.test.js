import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyScheduleEntriesForOverride,
  formatOverrideDate,
  getOverrideTargetDay,
  normalizeScheduleDay,
  normalizeOverrideDate,
} from './dayOverrides.js';

test('normalizes Polish weekday labels with or without diacritics', () => {
  assert.equal(normalizeScheduleDay('Piątek'), 'friday');
  assert.equal(normalizeScheduleDay('sroda'), 'wednesday');
});

test('copies matching weekday classes into the selected date weekday', () => {
  const classes = [
    { courseId: 1, day: 'Piątek', time: '10:00 - 11:30' },
    { courseId: 2, day: 'Wtorek', time: '12:00 - 13:30' },
  ];
  const copies = copyScheduleEntriesForOverride(classes, {
    date: '2026-12-22',
    sourceDay: 'friday',
  });

  assert.equal(getOverrideTargetDay('2026-12-22'), 'tuesday');
  assert.deepEqual(copies.map(({ courseId, day, isDayOverrideCopy }) => ({
    courseId,
    day,
    isDayOverrideCopy,
  })), [{ courseId: 1, day: 'Wtorek', isDayOverrideCopy: true }]);
});

test('copies classes when the source weekday is supplied as dayOfWeek', () => {
  const copies = copyScheduleEntriesForOverride(
    [{ courseId: 7, dayOfWeek: 'Friday', time: '10:00 - 11:00' }],
    { date: '2026-12-22', sourceDay: 'friday' }
  );

  assert.deepEqual(copies.map(({ courseId, day }) => ({ courseId, day })), [
    { courseId: 7, day: 'Wtorek' },
  ]);
});

test('does not duplicate a class when the source is already the date weekday', () => {
  assert.deepEqual(copyScheduleEntriesForOverride(
    [{ day: 'Wtorek' }],
    { date: '2026-12-22', sourceDay: 'tuesday' }
  ), []);
});

test('normalizes database date values before formatting and calculating weekdays', () => {
  const databaseDate = new Date('2026-12-22T00:00:00.000Z');
  assert.equal(normalizeOverrideDate(databaseDate), '2026-12-22');
  assert.equal(normalizeOverrideDate('2026-12-22T00:00:00.000Z'), '2026-12-22');
  assert.equal(normalizeOverrideDate('Tue Dec 22 2026 00:00:00 GMT+0000'), '2026-12-22');
  assert.equal(getOverrideTargetDay(databaseDate), 'tuesday');
  assert.equal(formatOverrideDate(databaseDate), '22.12.2026');
});

test('returns invalid date input without constructing an Invalid Date label', () => {
  assert.equal(normalizeOverrideDate('not-a-date'), null);
  assert.equal(formatOverrideDate('not-a-date'), 'not-a-date');
});
