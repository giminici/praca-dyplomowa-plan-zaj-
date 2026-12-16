import test from 'node:test';
import assert from 'node:assert/strict';
import { getScheduleSearchSuggestions, scheduleEntryMatchesSearch } from './scheduleSearch.js';

test('search suggestions include unique lecturers, rooms and courses from schedule entries', () => {
  assert.deepEqual(getScheduleSearchSuggestions([
    { lecturer: 'Anna Nowak', room: 'Sala 101', name: 'Algorytmy' },
    { lecturer: 'Anna Nowak', room: 'Sala 101', przedmiot: 'Bazy danych' },
    { lecturer: ' ', room: '', name: null },
  ]), [
    { type: 'Wykładowca', value: 'Anna Nowak' },
    { type: 'Sala', value: 'Sala 101' },
    { type: 'Zajęcia', value: 'Algorytmy' },
    { type: 'Zajęcia', value: 'Bazy danych' },
  ]);
});

test('schedule search matches course, lecturer, room and group regardless of case', () => {
  const entry = {
    name: 'Algorytmy',
    lecturer: 'Anna Nowak',
    room: 'Sala 101',
    group: 'INF-1',
  };

  assert.equal(scheduleEntryMatchesSearch(entry, 'anna'), true);
  assert.equal(scheduleEntryMatchesSearch(entry, 'SALA 101'), true);
  assert.equal(scheduleEntryMatchesSearch(entry, 'inf-1'), true);
  assert.equal(scheduleEntryMatchesSearch(entry, 'fizyka'), false);
  assert.equal(scheduleEntryMatchesSearch(entry, ''), true);
});
