import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateManualPlanMetrics } from './manualPlanMetrics.js';

test('manual plan metrics report coverage, late classes, and gaps', () => {
  const courses = [{ courseId: 1 }, { courseId: 2 }, { courseId: 3 }];
  const entries = [
    { courseId: 1, day: 'Poniedziałek', time: '08:00 - 09:00' },
    { courseId: 2, day: 'Poniedziałek', time: '09:30 - 10:30' },
  ];
  assert.deepEqual(calculateManualPlanMetrics({ courses, entries }), {
    hard: { ok: 2, total: 3 },
    hardOkPct: 67,
    soft: { ok: 2, total: 3 },
    softOkPct: 67,
  });
});

test('manual plan metrics count only scheduled required courses and handle empty plans', () => {
  assert.deepEqual(calculateManualPlanMetrics({
    courses: [{ courseId: 1 }, { courseId: 2 }],
    entries: [{ courseId: 1, day: 'Poniedziałek', time: '18:00 - 19:00' }],
  }), {
    hard: { ok: 1, total: 2 },
    hardOkPct: 50,
    soft: { ok: 0, total: 1 },
    softOkPct: 0,
  });

  assert.deepEqual(calculateManualPlanMetrics({}), {
    hard: { ok: 0, total: 0 },
    hardOkPct: 100,
    soft: { ok: 0, total: 0 },
    softOkPct: 100,
  });
});
