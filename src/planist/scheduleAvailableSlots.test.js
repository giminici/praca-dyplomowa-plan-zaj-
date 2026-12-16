import assert from 'node:assert/strict';
import test from 'node:test';
import { getAvailableSuggestionsForScheduleCell } from './scheduleAvailableSlots.js';

test('highlights all grid slots covered by an available move and identifies its start slot', () => {
  const suggestions = [{ day: 'Poniedziałek', startTime: '09:00' }];
  const firstCell = getAvailableSuggestionsForScheduleCell({
    day: 'monday',
    startTime: '09:00',
    rowSpan: 1,
    duration: 45,
    suggestions,
  });
  const nextCell = getAvailableSuggestionsForScheduleCell({
    day: 'Poniedziałek',
    startTime: '09:15',
    rowSpan: 1,
    duration: 45,
    suggestions,
  });

  assert.deepEqual(firstCell, { highlighted: [suggestions[0]], starts: [suggestions[0]] });
  assert.deepEqual(nextCell, { highlighted: [suggestions[0]], starts: [] });
});

test('does not highlight a slot for a different day or an invalid start time', () => {
  const suggestions = [
    { day: 'Wtorek', startTime: '09:00' },
    { day: 'Poniedziałek', startTime: 'invalid' },
  ];

  assert.deepEqual(
    getAvailableSuggestionsForScheduleCell({
      day: 'Poniedziałek',
      startTime: '09:00',
      duration: 60,
      suggestions,
    }),
    { highlighted: [], starts: [] }
  );
});
