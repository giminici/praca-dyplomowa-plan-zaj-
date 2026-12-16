import test from 'node:test';
import assert from 'node:assert/strict';
import { getScheduleSemesters, scheduleMatchesSelection } from './schedulePlanSelectionUtils.js';

const planKeys = [
  '1|STAC|INF',
  '1|STAC|IDSI',
  '2|STAC|IOSI',
  '2|NSTAC|CTS',
];

test('available semesters use study mode and direction for semester one', () => {
  assert.deepEqual(getScheduleSemesters(planKeys, 'STAC', 'INF'), ['1', '2']);
  assert.deepEqual(getScheduleSemesters(planKeys, 'NSTAC', 'INF'), ['2']);
});

test('selection matches semester-one direction but not later specializations', () => {
  assert.equal(scheduleMatchesSelection('1|STAC|INF', {
    studyMode: 'STAC',
    direction: 'INF',
    semester: '1',
  }), true);
  assert.equal(scheduleMatchesSelection('1|STAC|IDSI', {
    studyMode: 'STAC',
    direction: 'INF',
    semester: '1',
  }), false);
  assert.equal(scheduleMatchesSelection('2|STAC|IOSI', {
    studyMode: 'STAC',
    direction: 'INF',
    semester: '2',
  }), true);
  assert.equal(scheduleMatchesSelection('2|NSTAC|CTS', {
    studyMode: 'STAC',
    direction: 'INF',
    semester: '2',
  }), false);
});
