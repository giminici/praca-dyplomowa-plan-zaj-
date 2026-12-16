import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getAdjacentBlockStartTime,
  getAdjacentBlockStartCandidates,
  getAdjacentPlacementPreference,
  getDropPreviewPosition,
  getDropLaneIndex,
  getDropLaneCount,
  getDropStartTime,
  getGrabbedTimeOffset,
  isDropWithinSchedule,
  getScheduleDisplayEntryKey,
  getShiftedStartTime,
} from './scheduleDragPlacement.js';

test('drop lane follows the target half in a one-drop move', () => {
  assert.equal(getDropLaneIndex({
    pointerX: 40,
    cellLeft: 0,
    cellWidth: 200,
    laneCount: 2,
    sourceLane: 0,
    targetHasItems: true,
  }), 0);
  assert.equal(getDropLaneIndex({
    pointerX: 160,
    cellLeft: 0,
    cellWidth: 200,
    laneCount: 2,
    sourceLane: 0,
    targetHasItems: true,
  }), 1);
  assert.equal(getDropLaneIndex({
    pointerX: 160,
    cellLeft: 0,
    cellWidth: 200,
    laneCount: 1,
    sourceLane: 1,
    targetHasItems: false,
  }), 0);
});

test('drop lane follows thirds when three blocks share the destination time', () => {
  const neighbors = [
    { planEntryId: 1, courseId: 10, sourceStart: '10:00', duration: 60 },
    { planEntryId: 2, courseId: 20, sourceStart: '10:00', duration: 60 },
  ];
  const movingEntry = { planEntryId: 3, courseId: 30, startTime: '09:00' };
  const laneCount = getDropLaneCount(neighbors, '10:00', 60, movingEntry);

  assert.equal(laneCount, 3);
  assert.deepEqual([20, 150, 280].map((pointerX) => getDropLaneIndex({
    pointerX,
    cellLeft: 0,
    cellWidth: 300,
    laneCount,
    sourceLane: 0,
    targetHasItems: true,
  })), [0, 1, 2]);
});

test('drop lane count is calculated at the destination time for 30- and 45-minute moves', () => {
  const entries = [
    { planEntryId: 1, courseId: 10, sourceStart: '10:00', duration: 30 },
    { planEntryId: 2, courseId: 20, sourceStart: '10:30', duration: 45 },
    { planEntryId: 3, courseId: 30, sourceStart: '10:45', duration: 30 },
  ];
  const movingEntry = { planEntryId: 9, courseId: 90, startTime: '09:30' };

  assert.equal(getDropLaneCount(entries, '10:00', 45, movingEntry), 2);
  assert.equal(getDropLaneCount(entries, '10:15', 45, movingEntry), 3);
  assert.equal(getDropLaneCount(entries, '11:30', 45, movingEntry), 1);
  assert.equal(getDropLaneCount([
    { planEntryId: 4, courseId: 40, sourceStart: '10:00', duration: 45, lane: 2, laneCount: 3 },
  ], '10:15', 30, movingEntry), 3);
});

test('display keys distinguish identical schedule entries without plan entry IDs', () => {
  const first = { courseId: 42, day: 'Poniedziałek', time: '10:00 - 11:00' };
  const second = { ...first };

  assert.notEqual(
    getScheduleDisplayEntryKey(first, 'monday|10:00', 0),
    getScheduleDisplayEntryKey(second, 'monday|10:00', 1)
  );
  assert.equal(
    getScheduleDisplayEntryKey({ planEntryId: 123, courseId: 42 }, 'monday|10:00', 0),
    '123'
  );
});

test('grabbed block position maps to the highlighted 15-minute row', () => {
  const grabOffset = getGrabbedTimeOffset(74, 10, 90);

  assert.equal(grabOffset, 30);
  assert.equal(getDropStartTime('10:00', 2, grabOffset), '10:00');
});

test('grab offset is limited to the block duration', () => {
  assert.equal(getGrabbedTimeOffset(200, 0, 30), 15);
});

test('drop preview starts at the grabbed point-relative time, including slots before the hovered cell', () => {
  assert.deepEqual(getDropPreviewPosition(0, 60, 90), {
    offsetSlots: -4,
    slotCount: 6,
  });
  assert.deepEqual(getDropPreviewPosition(6, 60, 90), {
    offsetSlots: 2,
    slotCount: 6,
  });
});

test('drop time rejects invalid rows and results outside the day', () => {
  assert.equal(getDropStartTime('00:00', 0, 30), null);
  assert.equal(getDropStartTime('23:45', 1, 0), null);
  assert.equal(getDropStartTime('23:30', 1, 0), '23:45');
  assert.equal(getDropStartTime('25:00', 0, 0), null);
  assert.equal(getDropStartTime('10:00', Number.NaN, 0), null);
});

test('drop placement must stay within the schedule time range', () => {
  assert.equal(isDropWithinSchedule('07:00', 60), true);
  assert.equal(isDropWithinSchedule('20:30', 30), true);
  assert.equal(isDropWithinSchedule('06:45', 30), false);
  assert.equal(isDropWithinSchedule('20:45', 30), false);
  assert.equal(isDropWithinSchedule('20:00', 0), false);
});

test('highlighted 15-minute row determines the exact drop start', () => {
  assert.equal(getDropStartTime('10:00', 2, 30), '10:00');
  assert.equal(getDropStartTime('10:00', 3, 15), '10:30');
});

test('keyboard movement shifts a block by one 15-minute slot', () => {
  assert.equal(getShiftedStartTime('10:00', 'up'), '09:45');
  assert.equal(getShiftedStartTime('10:00', 'down'), '10:15');
  assert.equal(getShiftedStartTime('00:00', 'up'), '00:00');
  assert.equal(getShiftedStartTime('23:45', 'down'), '23:45');
  assert.equal(getShiftedStartTime('25:00', 'down'), null);
});

test('adjacent placement chooses exact neighbors or keeps a 15-minute break', () => {
  assert.equal(getAdjacentBlockStartTime({
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    durationMinutes: 60,
    preferredStartMinutes: 540,
  }), '09:00');

  assert.equal(getAdjacentBlockStartTime({
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    durationMinutes: 60,
    preferredStartMinutes: 720,
  }), '11:00');
});

test('adjacent placement candidates prefer exact chronological neighbors over parallel placement', () => {
  assert.deepEqual(getAdjacentBlockStartCandidates({
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    durationMinutes: 60,
    preferredStartMinutes: 540,
  }), ['09:00', '11:00', '10:00']);
  assert.deepEqual(getAdjacentBlockStartCandidates({
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    durationMinutes: 60,
    preferredStartMinutes: 720,
  }), ['11:00', '09:00', '10:00']);
  assert.deepEqual(getAdjacentBlockStartCandidates({
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    durationMinutes: 60,
    preferredStartMinutes: 540,
    preferredPlacement: 'parallel',
  }), ['10:00', '11:00', '09:00']);
  assert.deepEqual(getAdjacentBlockStartCandidates({
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    durationMinutes: 45,
    preferredStartMinutes: 540,
    parallelStartMinutes: 615,
    preferredPlacement: 'parallel',
  }), ['10:15', '10:00', '11:00', '09:15']);
});

test('drop position chooses before, parallel, or after placement', () => {
  assert.equal(getAdjacentPlacementPreference(0.2), 'before');
  assert.equal(getAdjacentPlacementPreference(0.5), 'parallel');
  assert.equal(getAdjacentPlacementPreference(0.8), 'after');
});

test('overlapping drop time prefers parallel placement even when the drop is near an edge', () => {
  assert.equal(getAdjacentPlacementPreference(0.2, {
    targetStartMinutes: 600,
    targetEndMinutes: 660,
    movingStartMinutes: 615,
    durationMinutes: 45,
  }), 'parallel');
});

test('adjacent placement candidates omit options outside the schedule', () => {
  assert.deepEqual(getAdjacentBlockStartCandidates({
    targetStartMinutes: 420,
    targetEndMinutes: 480,
    durationMinutes: 60,
    preferredStartMinutes: 360,
  }), ['08:00', '07:00']);
});
