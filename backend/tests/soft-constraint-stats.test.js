const assert = require('node:assert/strict');
const test = require('node:test');
const { calculateSoftConstraintStats } = require('../common/soft-constraint-stats');

test('soft stats score the configured preferred start-time range and same-group max gap', () => {
  const result = calculateSoftConstraintStats([
    { courseId: 1, day: 'Poniedziałek', start: 480, duration: 60, group: ['A'], semestr: '1', tryb: 'STAC' },
    { courseId: 2, day: 'Poniedziałek', start: 600, duration: 60, group: ['A'], semestr: '1', tryb: 'STAC' },
    { courseId: 5, day: 'Poniedziałek', start: 690, duration: 60, group: ['A'], semestr: '1', tryb: 'STAC' },
    { courseId: 3, day: 'Poniedziałek', start: 480, duration: 60, group: ['B'], semestr: '1', tryb: 'STAC' },
    { courseId: 4, day: 'Wtorek', start: 1080, duration: 60, group: ['A'], semestr: '1', tryb: 'STAC' },
  ], {
    lateEnabled: false,
    windowsEnabled: false,
    preferredTimeRange: { start: 480, end: 600 },
    maxWindowMinutes: 30,
  });

  assert.deepEqual(result, {
    soft: { ok: 4, total: 7 },
    softOkPct: 57,
  });
});

test('same-named groups in different semesters do not share max-window gaps', () => {
  const result = calculateSoftConstraintStats([
    { courseId: 1, day: 'Poniedziałek', start: 480, duration: 60, group: ['A'], semestr: '1', tryb: 'STAC' },
    { courseId: 2, day: 'Poniedziałek', start: 720, duration: 60, group: ['A'], semestr: '3', tryb: 'STAC' },
  ], {
    lateEnabled: false,
    windowsEnabled: false,
    maxWindowMinutes: 30,
  });

  assert.deepEqual(result, {
    soft: { ok: 0, total: 0 },
    softOkPct: 100,
  });
});
