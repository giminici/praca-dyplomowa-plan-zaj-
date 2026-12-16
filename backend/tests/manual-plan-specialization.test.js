const test = require('node:test');
const assert = require('node:assert/strict');
const {
  matchesManualPlanSpecialization,
  isSemesterOneCommonCourse,
  isSemesterOneCommonLecture,
  getSharedPlanSpecializations,
  getSemesterOneCounterpartSpecialization,
} = require('../common/manual-plan-specialization');

test('semester-one catalog separates INF and IDSI-specific subjects', () => {
  assert.equal(matchesManualPlanSpecialization('INF', 'INF', '1'), true);
  assert.equal(matchesManualPlanSpecialization('IDSI', 'INF', '1'), false);
  assert.equal(matchesManualPlanSpecialization('IDSI', 'IDSI', '1'), true);
  assert.equal(matchesManualPlanSpecialization('INF', 'IDSI', '1'), false);
  assert.equal(matchesManualPlanSpecialization('Informatyka', 'INF', '1'), true);
  assert.equal(matchesManualPlanSpecialization('inf', 'IDSI', '1'), false);
  assert.equal(matchesManualPlanSpecialization('idsi', 'IDSI', '1'), true);
  assert.equal(matchesManualPlanSpecialization('', 'INF', '1'), true);
  assert.equal(matchesManualPlanSpecialization('', 'IDSI', '1'), true);
  assert.equal(matchesManualPlanSpecialization('INF+IDSI', 'INF', '1'), false);
  assert.equal(matchesManualPlanSpecialization('INF+IDSI', 'IDSI', '1'), false);
});

test('manual plan specialization matching keeps existing behavior in other semesters', () => {
  assert.equal(matchesManualPlanSpecialization('CTS+IOSI', 'CTS+IOSI+ISP', '5'), true);
  assert.equal(matchesManualPlanSpecialization('CTS+ISP', 'CTS', '5'), true);
  assert.equal(matchesManualPlanSpecialization('CTS+ISP+IOSI', 'CTS', '5'), true);
  assert.equal(matchesManualPlanSpecialization('CTS+ISP+IOSI', 'CTS+ISP', '5'), true);
  assert.equal(matchesManualPlanSpecialization('ISP', 'CTS', '5'), false);
  assert.equal(matchesManualPlanSpecialization('IDSI', 'INF', '2'), false);
  assert.equal(matchesManualPlanSpecialization('', 'CTS', '5'), true);
});

test('semester-one common courses have the opposite INF/IDSI plan as a counterpart', () => {
  assert.equal(isSemesterOneCommonCourse('1', null), true);
  assert.equal(isSemesterOneCommonCourse('1', ''), true);
  assert.equal(isSemesterOneCommonCourse('1', 'INF'), false);
  assert.equal(isSemesterOneCommonCourse('2', ''), false);
  assert.equal(getSemesterOneCounterpartSpecialization('1', 'INF'), 'IDSI');
  assert.equal(getSemesterOneCounterpartSpecialization('1', 'IDSI'), 'INF');
  assert.equal(getSemesterOneCounterpartSpecialization('2', 'INF'), '');
});

test('only first-semester common lectures are synchronized', () => {
  assert.equal(isSemesterOneCommonLecture('1', null, 'wykład'), true);
  assert.equal(isSemesterOneCommonLecture('1', '', 'LECTURE'), true);
  assert.equal(isSemesterOneCommonLecture('1', null, 'ćwiczenia'), false);
  assert.equal(isSemesterOneCommonLecture('1', 'INF', 'wykład'), false);
  assert.equal(isSemesterOneCommonLecture('2', null, 'wykład'), false);
});

test('all CTS/IOSI/ISP blocks and CTS/ISP lectures and labs sync to named specializations', () => {
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+IOSI+ISP', 'wykład'), ['CTS', 'IOSI', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+ISP', 'LECTURE'), ['CTS', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'ASiSK+PBDiOU+M3D', 'wykład'), ['CTS', 'IOSI', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+IOSI+ISP', 'laboratorium'), ['CTS', 'IOSI', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'PBDiOU+ASiSK+M3D', 'ćwiczenia'), ['CTS', 'IOSI', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+IOSI+ISP', 'projekt'), ['CTS', 'IOSI', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+IOSI+ISP', ''), ['CTS', 'IOSI', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+ISP', 'laboratorium'), ['CTS', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'ASiSK+M3D', 'Laboratoria'), ['CTS', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+ISP', 'LAB'), ['CTS', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+ISP', 'Wykład/Laboratorium'), ['CTS', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+ISP', 'Laboratorium komputerowe'), ['CTS', 'ISP']);
  assert.deepEqual(getSharedPlanSpecializations('5', 'CTS+ISP', 'ćwiczenia'), []);
  assert.deepEqual(getSharedPlanSpecializations('4', 'CTS+IOSI+ISP', 'ćwiczenia'), []);
  assert.deepEqual(getSharedPlanSpecializations('4', 'CTS+ISP', 'laboratorium'), []);
});
