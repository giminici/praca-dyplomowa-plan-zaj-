const test = require('node:test');
const assert = require('node:assert/strict');
const { diagnoseUnscheduledItem } = require('../common/scheduler');

test('diagnoses a room capacity constraint for an unscheduled class', () => {
  const reasons = diagnoseUnscheduledItem(
    { duration: 60, students: new Set(Array.from({ length: 20 }, (_, index) => index)) },
    ['Poniedzialek'],
    { Poniedzialek: [480] },
    {},
    {},
    [1],
    { 1: 10 },
    22 * 60
  );

  assert.ok(reasons.some((reason) => reason.includes('liczby miejsc')));
});

test('reports combined constraints when candidates exist but no complete assignment was found', () => {
  const reasons = diagnoseUnscheduledItem(
    { duration: 60, students: new Set(), lecturerId: 7 },
    ['Poniedzialek'],
    { Poniedzialek: [480] },
    {},
    {},
    [1],
    { 1: 30 },
    22 * 60
  );

  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /wspólnego rozwiązania/);
});
