import test from 'node:test';
import assert from 'node:assert/strict';
import { courseMatchesSemesterOption } from './generatorSelection.js';

test('semester option only contains courses assigned to its direction or specialization', () => {
  assert.equal(courseMatchesSemesterOption('INF', 'INF'), true);
  assert.equal(courseMatchesSemesterOption('IDSI', 'INF'), false);
  assert.equal(courseMatchesSemesterOption('CTS', 'CTS'), true);
  assert.equal(courseMatchesSemesterOption('IOSI', 'CTS'), false);
});

test('combined specializations contain their assigned courses, while general courses stay separate', () => {
  assert.equal(courseMatchesSemesterOption('CTS', 'CTS+IOSI'), true);
  assert.equal(courseMatchesSemesterOption('CTS+IOSI', 'CTS'), false);
  assert.equal(courseMatchesSemesterOption('', 'CTS'), false);
  assert.equal(courseMatchesSemesterOption('', ''), true);
  assert.equal(courseMatchesSemesterOption('CTS', ''), false);
});
