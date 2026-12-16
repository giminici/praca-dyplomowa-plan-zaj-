import test from 'node:test';
import assert from 'node:assert/strict';
import {
  courseMatchesSelectedSpecialization,
  hasInfAndIdsiVariantPair,
  parsePlanVariantKey,
  planVariantMatchesSelectedDirection,
  resolvePlanSemester,
  resolvePlanStudyMode,
  resolveStudyModeForSemester,
} from './planFilters.js';

test('semester-one manual plan distinguishes INF and IDSI while including common courses', () => {
  assert.equal(courseMatchesSelectedSpecialization('Informatyka', 'INF'), true);
  assert.equal(courseMatchesSelectedSpecialization('INF', 'INF'), true);
  assert.equal(courseMatchesSelectedSpecialization('IDSI', 'INF'), false);
  assert.equal(courseMatchesSelectedSpecialization('IDSI', 'IDSI'), true);
  assert.equal(courseMatchesSelectedSpecialization('Informatyka', 'IDSI'), false);
  assert.equal(courseMatchesSelectedSpecialization('', 'INF'), true);
  assert.equal(courseMatchesSelectedSpecialization('', 'IDSI'), true);
});

test('plan variant keys support generated and manual key ordering', () => {
  assert.deepEqual(parsePlanVariantKey('5|STAC|ASiSK+M3D'), {
    semester: '5',
    specialization: 'CTS+ISP',
    studyMode: 'STAC',
  });
  assert.deepEqual(parsePlanVariantKey('5|CTS+ISP|STAC'), {
    semester: '5',
    specialization: 'CTS+ISP',
    studyMode: 'STAC',
  });
  assert.deepEqual(parsePlanVariantKey('6|NSTAC|'), {
    semester: '6',
    specialization: '',
    studyMode: 'NSTAC',
  });
});

test('INF and IDSI variants from the same semester and mode stay separate', () => {
  assert.equal(hasInfAndIdsiVariantPair(['1|INF|STAC', '1|IDSI|STAC']), true);
  assert.equal(hasInfAndIdsiVariantPair(['1|INF|STAC', '2|IDSI|STAC']), false);
  assert.equal(hasInfAndIdsiVariantPair(['1|INF|STAC', '1|IDSI|NSTAC']), false);
  assert.equal(hasInfAndIdsiVariantPair(['1|INF+IDSI|STAC']), false);
});

test('course specialization aliases are matched without case sensitivity', () => {
  assert.equal(courseMatchesSelectedSpecialization('ASISK', 'CTS'), true);
  assert.equal(courseMatchesSelectedSpecialization('asisk', 'CTS'), true);
  assert.equal(courseMatchesSelectedSpecialization('PBDIOU', 'IOSI'), true);
  assert.equal(courseMatchesSelectedSpecialization('pbdiou', 'IOSI'), true);
  assert.equal(courseMatchesSelectedSpecialization('M3D', 'ISP'), true);
  assert.equal(courseMatchesSelectedSpecialization('ASISK+PBDIOU+M3D', 'CTS'), true);
  assert.equal(courseMatchesSelectedSpecialization('ASISK+PBDIOU+M3D', 'ISP'), true);
});

test('semester-one direction selection matches only the generated direction variant', () => {
  assert.equal(planVariantMatchesSelectedDirection('INF', 'INF'), true);
  assert.equal(planVariantMatchesSelectedDirection('Informatyka', 'INF'), true);
  assert.equal(planVariantMatchesSelectedDirection('IDSI', 'INF'), false);
  assert.equal(planVariantMatchesSelectedDirection('Ogólne', 'INF'), false);
});

test('semester switch selects a study mode available in the target semester', () => {
  const planKeys = ['2|Ogólne|STAC', '3|Ogólne|NSTAC', '4|CTS|STAC'];

  assert.equal(resolveStudyModeForSemester(planKeys, '3', 'STAC'), 'NSTAC');
  assert.equal(resolveStudyModeForSemester(planKeys, '4', 'STAC'), 'STAC');
  assert.equal(resolveStudyModeForSemester(planKeys, '5', 'NSTAC'), 'NSTAC');
});

test('saved structured plans resolve mode and semester from the selected variant key', () => {
  const savedPlan = {
    '3|NSTAC|': { plan: [{ name: 'Zajęcia zaoczne' }] },
    '4|STAC|': { plan: [{ name: 'Zajęcia dzienne' }] },
  };

  assert.equal(resolvePlanStudyMode(savedPlan, '3|NSTAC|'), 'NSTAC');
  assert.equal(resolvePlanSemester(savedPlan, '3|NSTAC|'), '3');
  assert.equal(resolvePlanStudyMode(savedPlan), 'NSTAC');
  assert.equal(resolvePlanSemester(savedPlan), '3');
});

test('plan mode resolution skips missing fields before using a variant key', () => {
  assert.equal(resolvePlanStudyMode({
    studyMode: undefined,
    results: { '6|NSTAC|CTS': { plan: [] } },
  }), 'NSTAC');
  assert.equal(resolvePlanStudyMode({ metadata: { studyMode: 'NST' } }), 'NSTAC');
});
