import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getScheduleEntryConflict,
  getScheduleEntryHighlightKeys,
  matchesScheduleEntryConflict,
} from './scheduleConflictHighlights.js';

test('restores highlighting by plan entry, course and scheduled location', () => {
  const conflictEntry = { planEntryId: 12, courseId: 5, day: 'Monday', time: '09:00 - 10:00' };
  const sameCourseEntry = { planEntryId: 22, courseId: 5, day: 'Tuesday', time: '09:00 - 10:00' };
  const conflict = { left: conflictEntry, right: null };

  assert.deepEqual(
    getScheduleEntryHighlightKeys(conflictEntry),
    ['plan-entry:12', 'course:5', 'location:monday|09:00']
  );
  assert.equal(matchesScheduleEntryConflict(sameCourseEntry, conflict), true);
});

test('click selection prefers the conflict matching the highlighted block id', () => {
  const entry = { planEntryId: 22, courseId: 5, day: 'Tuesday', time: '09:00 - 10:00' };
  const conflicts = [
    { left: { planEntryId: 12, courseId: 5, day: 'Monday', time: '09:00 - 10:00' } },
    { left: entry },
  ];

  assert.equal(getScheduleEntryConflict(entry, conflicts), conflicts[1]);
});

test('click selection falls back to the highlighted day and start time when ids are missing', () => {
  const entry = { courseId: 5, day: 'Tuesday', time: '09:00 - 10:00' };
  const conflicts = [
    { left: { courseId: 5, day: 'Monday', time: '09:00 - 10:00' }, name: 'Poniedziałkowy blocker' },
    { left: { courseId: 5, day: 'Tuesday', time: '09:00 - 10:00' }, name: 'Wtorkowy blocker' },
  ];

  assert.equal(getScheduleEntryConflict(entry, conflicts), conflicts[1]);
});

