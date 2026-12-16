import test from 'node:test';
import assert from 'node:assert/strict';
import { getScheduleExportLayouts } from './scheduleExportLayout.js';

test('export layout matches parallel block widths and vertical offsets from the schedule view', () => {
  const schedule = [
    {
      monday: {
        items: [
          { name: 'Pierwsze zajęcia', widthWeight: 1, durationRowSpan: 4 },
          { name: 'Później rozpoczynające się', widthWeight: 2, durationRowSpan: 2, offsetSlots: 1 },
        ],
      },
    },
    { monday: { items: [{ name: 'Kolejne zajęcia', widthWeight: 1, durationRowSpan: 3 }] } },
    { monday: { items: [] } },
    { monday: { items: [] } },
  ];

  const [layout] = getScheduleExportLayouts(schedule, ['monday']);

  assert.equal(layout.laneCount, 2);
  assert.deepEqual(
    layout.placements.map(({ item, actualRowIndex, rowSpan, startFraction, widthFraction }) => ({
      name: item.name,
      actualRowIndex,
      rowSpan,
      startFraction,
      widthFraction,
    })),
    [
      { name: 'Pierwsze zajęcia', actualRowIndex: 0, rowSpan: 4, startFraction: 0, widthFraction: 1 / 3 },
      { name: 'Później rozpoczynające się', actualRowIndex: 1, rowSpan: 2, startFraction: 1 / 3, widthFraction: 2 / 3 },
      { name: 'Kolejne zajęcia', actualRowIndex: 1, rowSpan: 3, startFraction: 0, widthFraction: 1 },
    ],
  );
});

test('export layout uses concurrent lanes instead of counting every overlapping-chain item', () => {
  const schedule = Array.from({ length: 13 }, (_, rowIndex) => ({
    monday: {
      laneCount: rowIndex === 0 ? 2 : undefined,
      items: rowIndex === 0
        ? [
          { name: 'Język angielski', lane: 0, durationRowSpan: 6 },
          { name: 'Wychowanie fizyczne', lane: 1, durationRowSpan: 6, offsetSlots: 2 },
          { name: 'Podstawy programowania II', lane: 0, durationRowSpan: 6, offsetSlots: 7 },
        ]
        : [],
    },
  }));

  const [layout] = getScheduleExportLayouts(schedule, ['monday']);

  assert.equal(layout.laneCount, 2);
  assert.deepEqual(
    layout.placements.map(({ item, startFraction, widthFraction }) => ({
      name: item.name,
      startFraction,
      widthFraction,
    })),
    [
      { name: 'Język angielski', startFraction: 0, widthFraction: 0.5 },
      { name: 'Wychowanie fizyczne', startFraction: 0.5, widthFraction: 0.5 },
      { name: 'Podstawy programowania II', startFraction: 0, widthFraction: 0.5 },
    ],
  );
});