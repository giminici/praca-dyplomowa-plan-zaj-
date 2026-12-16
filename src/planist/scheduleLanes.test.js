import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getScheduleBlockGridColumn,
  getScheduleLaneGridTemplate,
  layoutScheduleLanes,
} from './scheduleLanes.js';

test('overlapping chains use only the number of lanes needed for concurrent classes', () => {
  const layout = layoutScheduleLanes([
    { name: 'Język angielski', startMinutes: 9 * 60, duration: 90 },
    { name: 'Wychowanie fizyczne', startMinutes: 9 * 60 + 30, duration: 90 },
    { name: 'Podstawy programowania II', startMinutes: 10 * 60 + 45, duration: 90 },
  ]);

  assert.equal(layout.laneCount, 2);
  assert.deepEqual(layout.items.map(({ lane }) => lane), [0, 1, 0]);
});

test('classes starting when another ends can reuse its lane', () => {
  const layout = layoutScheduleLanes([
    { startMinutes: 9 * 60, duration: 90 },
    { startMinutes: 9 * 60 + 30, duration: 90 },
    { startMinutes: 11 * 60, duration: 60 },
  ]);

  assert.equal(layout.laneCount, 2);
  assert.deepEqual(layout.items.map(({ lane }) => lane), [0, 1, 0]);
});

test('a manually pinned left block stays in the left lane', () => {
  const layout = layoutScheduleLanes([
    { startMinutes: 9 * 60, duration: 60 },
    { startMinutes: 9 * 60, duration: 60, manualLane: 0 },
  ]);

  assert.equal(layout.laneCount, 2);
  assert.equal(layout.items[1].lane, 0);
});

test('three adjacent blocks keep equal tracks and compact when one leaves the group', () => {
  const threeBlockLayout = layoutScheduleLanes([
    { startMinutes: 9 * 60, duration: 60, manualLane: 0 },
    { startMinutes: 9 * 60, duration: 60, manualLane: 1 },
    { startMinutes: 9 * 60, duration: 60, manualLane: 2 },
  ]);
  assert.equal(threeBlockLayout.laneCount, 3);
  assert.deepEqual(threeBlockLayout.items.map(({ lane }) => lane), [0, 1, 2]);
  assert.equal(
    getScheduleLaneGridTemplate(threeBlockLayout.laneCount, threeBlockLayout.items.length),
    'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)'
  );
  assert.deepEqual(threeBlockLayout.items.map(({ lane }) => getScheduleBlockGridColumn({
    lane,
    laneCount: threeBlockLayout.laneCount,
  })), ['1 / span 1', '2 / span 1', '3 / span 1']);

  const twoBlockLayout = layoutScheduleLanes([
    { startMinutes: 9 * 60, duration: 60, manualLane: 1 },
    { startMinutes: 9 * 60, duration: 60, manualLane: 2 },
  ]);
  assert.equal(twoBlockLayout.laneCount, 2);
  assert.deepEqual(twoBlockLayout.items.map(({ lane }) => lane), [0, 1]);

  const singleBlockLayout = layoutScheduleLanes([
    { startMinutes: 9 * 60, duration: 60, manualLane: 2 },
  ]);
  assert.equal(singleBlockLayout.laneCount, 1);
  assert.equal(singleBlockLayout.items[0].lane, 0);
});

test('adjacent blocks use equal lane tracks and single blocks use full width', () => {
  assert.equal(getScheduleLaneGridTemplate(2, 2), 'minmax(0, 1fr) minmax(0, 1fr)');
  assert.equal(getScheduleLaneGridTemplate(3, 3), 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)');
  assert.equal(getScheduleLaneGridTemplate(1, 1), 'minmax(0, 1fr)');
});

test('adjacent blocks always stay in their own horizontal lane', () => {
  assert.equal(getScheduleBlockGridColumn({ lane: 0, laneCount: 2, widthWeight: 2 }), '1 / span 1');
  assert.equal(getScheduleBlockGridColumn({ lane: 1, laneCount: 2, widthWeight: 2 }), '2 / span 1');
  assert.equal(getScheduleBlockGridColumn({ lane: 0, laneCount: 3, widthWeight: 3 }), '1 / span 1');
});
