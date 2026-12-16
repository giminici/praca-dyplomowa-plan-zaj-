import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterPlanViewEntries,
  getPlanViewFilterOptions,
  resolvePlanEntryLecturerId,
} from './planViewFilters.js';

const entries = [
  {
    name: 'Wykład',
    lecturerId: 7,
    lecturer: 'Anna Kowalska',
    group: '1, 2',
    roomId: 101,
    room: 'Aula 1',
  },
  {
    name: 'Ćwiczenia',
    lecturerId: 8,
    lecturer: 'Jan Nowak',
    group: ['2'],
    roomId: 202,
    room: 'Sala 202',
  },
];

test('plan filters offer distinct lecturers, groups, and rooms', () => {
  const options = getPlanViewFilterOptions(entries);

  assert.deepEqual(options.groups, ['all', '1', '2']);
  assert.deepEqual(options.lecturers, [
    { value: 'all', label: 'Wszyscy prowadzący' },
    { value: 'lecturer:7', label: 'Anna Kowalska' },
    { value: 'lecturer:8', label: 'Jan Nowak' },
  ]);
  assert.deepEqual(options.rooms, [
    { value: 'all', label: 'Wszystkie sale' },
    { value: 'room:101', label: 'Aula 1' },
    { value: 'room:202', label: 'Sala 202' },
  ]);
});

test('plan filters combine lecturer, group, and room selections', () => {
  assert.deepEqual(
    filterPlanViewEntries(entries, {
      group: '2',
      lecturer: 'lecturer:8',
      room: 'room:202',
    }).map(({ name }) => name),
    ['Ćwiczenia'],
  );
  assert.deepEqual(
    filterPlanViewEntries(entries, { group: '1', lecturer: 'lecturer:8' }),
    [],
  );
});

test('resolves a lecturer ID for schedule entries that only include the lecturer name', () => {
  assert.equal(
    resolvePlanEntryLecturerId(
      { lecturer: 'Anna Kowalska' },
      [{ value: 7, label: 'Anna Kowalska' }]
    ),
    7,
  );
  assert.equal(
    resolvePlanEntryLecturerId({ lecturer: 'Unknown Lecturer' }, [{ value: 7, label: 'Anna Kowalska' }]),
    null,
  );
});
