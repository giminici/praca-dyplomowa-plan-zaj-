import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectGuestPlanFilters,
  filterGuestPlanData,
  getDefaultGuestSpecialization,
  getCurrentGuestPlanSnapshots,
  getGuestSpecializationOptions,
  getLatestGuestPlanSnapshots,
} from './guestPlanFilters.js';

test('collectGuestPlanFilters gathers unique lecturers and rooms', () => {
  const plansData = {
    results: {
      '5|IOSI|STAC': {
        plan: [
          { lecturer: 'Adam Kielak', room: 'Sala A' },
          { lecturer: 'Adam Kielak', room: 'Sala B' },
          { lecturer: 'Norbert Sacha', room: 'Sala A' },
        ],
      },
      '6|Ogólne|NSTAC': {
        plan: [
          { lecturer: 'Anna Nowak', room: 'Sala C' },
        ],
      },
    },
  };

  const filters = collectGuestPlanFilters(plansData);

  assert.deepEqual(filters.availableLecturers, ['all', 'Adam Kielak', 'Anna Nowak', 'Norbert Sacha']);
  assert.deepEqual(filters.availableRooms, ['all', 'Sala A', 'Sala B', 'Sala C']);
});

test('getLatestGuestPlanSnapshots selects the latest planner snapshot per semester and mode', () => {
  const latest = getLatestGuestPlanSnapshots([
    { planId: 4, planKey: '5|CTS|STAC', date: '2026-10-02' },
    { planId: 2, planKey: '5|IOSI|STAC', date: '2026-10-01' },
    { planId: 3, planKey: '6|IOSI|NSTAC', date: '2026-09-30' },
  ]);

  assert.deepEqual(latest, [
    {
      planId: 4,
      date: '2026-10-02',
      label: undefined,
      manual: false,
      semesterModes: ['5|STAC'],
      planKeys: ['5|CTS|STAC'],
    },
    {
      planId: 3,
      date: '2026-09-30',
      label: undefined,
      manual: false,
      semesterModes: ['6|NSTAC'],
      planKeys: ['6|IOSI|NSTAC'],
    },
  ]);
});

test('current guest snapshots preserve each selected variant across publications', () => {
  const snapshots = getCurrentGuestPlanSnapshots([
    { planId: 30, planKey: '5|STAC|CTS', date: '2026-10-10' },
    { planId: 31, planKey: '5|STAC|ISP', date: '2026-10-20' },
  ]);

  assert.deepEqual(
    snapshots.map(({ planId, planKeys }) => `${planId}|${planKeys.join(',')}`).sort(),
    ['30|5|STAC|CTS', '31|5|STAC|ISP'].sort(),
  );
});

test('getLatestGuestPlanSnapshots uses one whole latest report for all specializations in a semester', () => {
  const latest = getLatestGuestPlanSnapshots([
    { planId: 12, planKey: '5|STAC|CTS+ISP', date: '2026-10-05' },
    { planId: 13, planKey: '5|STAC|ASiSK+M3D', date: '2026-10-10' },
    { planId: 13, planKey: '5|STAC|IOSI', date: '2026-10-10' },
    { planId: 11, planKey: '5|IOSI|NSTAC', date: '2026-10-09' },
  ]);

  assert.deepEqual(latest, [
    {
      planId: 13,
      date: '2026-10-10',
      label: undefined,
      manual: false,
      semesterModes: ['5|STAC'],
      planKeys: ['5|STAC|ASiSK+M3D'],
    },
    {
      planId: 11,
      date: '2026-10-09',
      label: undefined,
      manual: false,
      semesterModes: ['5|NSTAC'],
      planKeys: ['5|IOSI|NSTAC'],
    },
  ]);
});

test('manual snapshots replace generated data for their semester and mode', () => {
  const latest = getLatestGuestPlanSnapshots([
    { planId: 30, planKey: '5|STAC|CTS', date: '2026-10-18', manual: true },
    { planId: 29, planKey: '5|STAC|ISP', date: '2026-10-17', manual: true },
    { planId: 28, planKey: '5|STAC|IOSI', date: '2026-10-16', manual: true },
    { planId: 15, planKey: '5|STAC|CTS+ISP+IOSI', date: '2026-10-15', manual: false },
    { planId: 22, planKey: '5|STAC|CTS', date: '2026-10-14', manual: true },
    { planId: 15, planKey: '6|STAC|Ogólne', date: '2026-10-15', manual: false },
  ]);

  assert.deepEqual(latest, [
    {
      planId: 15,
      date: '2026-10-15',
      label: undefined,
      manual: false,
      semesterModes: ['6|STAC'],
      planKeys: ['6|STAC|Ogólne'],
    },
    {
      planId: 30,
      date: '2026-10-18',
      label: undefined,
      manual: true,
      semesterModes: ['5|STAC'],
      planKeys: ['5|STAC|CTS'],
    },
    {
      planId: 29,
      date: '2026-10-17',
      label: undefined,
      manual: true,
      semesterModes: ['5|STAC'],
      planKeys: ['5|STAC|ISP'],
    },
    {
      planId: 28,
      date: '2026-10-16',
      label: undefined,
      manual: true,
      semesterModes: ['5|STAC'],
      planKeys: ['5|STAC|IOSI'],
    },
  ]);
});

test('filterGuestPlanData filters events by lecturer and room while preserving plan structure', () => {
  const plansData = {
    results: {
      '5|IOSI|STAC': {
        plan: [
          { lecturer: 'Adam Kielak', room: 'Sala A', name: 'Wykład 1' },
          { lecturer: 'Norbert Sacha', room: 'Sala B', name: 'Wykład 2' },
        ],
      },
      '6|Ogólne|NSTAC': {
        plan: [
          { lecturer: 'Adam Kielak', room: 'Sala C', name: 'Wykład 3' },
        ],
      },
    },
  };

  const filtered = filterGuestPlanData(plansData, {
    filterText: '',
    specFilter: 'all',
    semesterFilter: 'all',
    studyModeFilter: 'all',
    lecturerFilter: 'Adam Kielak',
    roomFilter: 'Sala A',
  });

  assert.deepEqual(Object.keys(filtered.results), ['5|Ogólne|STAC']);
  assert.equal(filtered.results['5|Ogólne|STAC'].plan.length, 1);
  assert.equal(filtered.results['5|Ogólne|STAC'].plan[0].name, 'Wykład 1');
  assert.deepEqual(filtered.results['5|Ogólne|STAC'].sourcePlanKeys, ['5|IOSI|STAC']);
});

test('filters and selects generated semester 5 keys with study mode before specialization', () => {
  const plansData = {
    results: {
      '5|STAC|PBDiOU': { plan: [{ name: 'Plan stacjonarny' }] },
      '5|NSTAC|PBDiOU': { plan: [{ name: 'Plan niestacjonarny' }] },
    },
  };
  const filters = {
    semesterFilter: '5',
    specFilter: 'IOSI',
    studyModeFilter: 'STAC',
  };

  const filtered = filterGuestPlanData(plansData, filters);

  assert.deepEqual(Object.keys(filtered.results), ['5|IOSI|STAC']);
});

test('filterGuestPlanData matches planner specialization behavior and combines shared lessons', () => {
  const sharedClass = {
    day: 'Poniedziałek',
    time: '08:00 - 09:00',
    name: 'Wspólny wykład',
    lecturer: 'Prowadzący',
    room: 'Sala 1',
    type: 'Wykład',
    specialization: '',
  };
  const filtered = filterGuestPlanData({
    results: {
      '5|STAC|IOSI': {
        plan: [
          sharedClass,
          { ...sharedClass, name: 'Zajęcia IOSI', specialization: 'PBDiOU' },
        ],
      },
      '5|STAC|ISP': {
        plan: [
          sharedClass,
          { ...sharedClass, name: 'Zajęcia ISP', specialization: 'M3D' },
        ],
      },
      '5|NSTAC|CTS': {
        plan: [{ ...sharedClass, name: 'Inny tryb', specialization: 'ASiSK' }],
      },
    },
  }, {
    semesterFilter: '5',
    specFilter: 'IOSI',
    studyModeFilter: 'STAC',
  });

  test('public semester one switches between INF and IDSI while retaining shared subjects', () => {
    const plans = {
      results: {
        '1|STAC|INF': {
          plan: [
            { name: 'Przedmiot INF', specjalnosc: 'Informatyka' },
            { name: 'Przedmiot wspólny', specjalnosc: '' },
          ],
        },
        '1|STAC|IDSI': {
          plan: [
            { name: 'Przedmiot IDSI', specjalnosc: 'IDSI' },
            { name: 'Przedmiot wspólny', specjalnosc: '' },
          ],
        },
      },
    };

    const infPlan = filterGuestPlanData(plans, {
      semesterFilter: '1',
      specFilter: 'INF',
      studyModeFilter: 'STAC',
    });
    const idsiPlan = filterGuestPlanData(plans, {
      semesterFilter: '1',
      specFilter: 'IDSI',
      studyModeFilter: 'STAC',
    });

    assert.deepEqual(
      Object.values(infPlan.results).flatMap((variant) => variant.plan.map((item) => item.name)).sort(),
      ['Przedmiot INF', 'Przedmiot wspólny'],
    );
    assert.deepEqual(
      Object.values(idsiPlan.results).flatMap((variant) => variant.plan.map((item) => item.name)).sort(),
      ['Przedmiot IDSI', 'Przedmiot wspólny'],
    );
  });

  assert.deepEqual(Object.keys(filtered.results), ['5|IOSI|STAC']);
  assert.deepEqual(
    filtered.results['5|IOSI|STAC'].plan.map((item) => item.name).sort(),
    ['Wspólny wykład', 'Zajęcia IOSI'],
  );
});

test('public timetable includes shared specialization variants in every matching specialization view', () => {
  const plansData = {
    results: {
      '5|STAC|ASiSK+PBDiOU+M3D': {
        plan: [
          { name: 'CTS z potrójnego wariantu', specjalnosc: 'ASISK' },
          { name: 'CTS+IOSI+ISP', specjalnosc: 'ASISK+PBDIOU+M3D' },
          { name: 'Wspólne zajęcia z potrójnego wariantu', specjalnosc: '' },
        ],
      },
      '5|STAC|PBDiOU+ASiSK': {
        plan: [{ name: 'Uwzględnione CTS+IOSI', specjalnosc: 'PBDIOU+ASiSK' }],
      },
      '5|STAC|ASiSK': {
        plan: [{ name: 'Uwzględnione CTS', specjalnosc: 'ASISK' }],
      },
      '5|STAC|ASiSK+M3D': {
        plan: [{ name: 'Uwzględnione CTS+ISP', specjalnosc: 'ASiSK+M3D' }],
      },
      '5|STAC|M3D': {
        plan: [{ name: 'Uwzględnione ISP', specjalnosc: 'M3D' }],
      },
      '5|STAC|IOSI': {
        plan: [
          { name: 'Wspólne zajęcia', specjalnosc: '' },
          { name: 'Pozostająca specjalność', specjalnosc: 'PBDiOU' },
        ],
      },
    },
  };

  const getVisibleCourses = (specFilter) => Object.values(
    filterGuestPlanData(plansData, { semesterFilter: '5', specFilter, studyModeFilter: 'STAC' }).results,
  ).flatMap((variant) => variant.plan.map((item) => item.name));

  assert.deepEqual(getVisibleCourses('CTS'), [
    'CTS z potrójnego wariantu',
    'CTS+IOSI+ISP',
    'Wspólne zajęcia z potrójnego wariantu',
    'Uwzględnione CTS+IOSI',
    'Uwzględnione CTS',
    'Uwzględnione CTS+ISP',
  ]);
  assert.deepEqual(getVisibleCourses('IOSI'), [
    'CTS+IOSI+ISP',
    'Wspólne zajęcia z potrójnego wariantu',
    'Uwzględnione CTS+IOSI',
    'Wspólne zajęcia',
    'Pozostająca specjalność',
  ]);
  assert.deepEqual(getVisibleCourses('ISP'), [
    'CTS+IOSI+ISP',
    'Wspólne zajęcia z potrójnego wariantu',
    'Uwzględnione CTS+ISP',
    'Uwzględnione ISP',
  ]);
});

test('public timetable shows CTS and ISP courses when their specialization is selected', () => {
  const plansData = {
    results: {
      '5|STAC|ASISK': {
        plan: [{ name: 'Kurs CTS', specjalnosc: 'ASISK' }],
      },
      '5|STAC|M3D': {
        plan: [{ name: 'Kurs ISP', specialization: 'M3D' }],
      },
      '5|STAC|ASISK+M3D': {
        plan: [{ name: 'Kurs CTS i ISP', specjalnosc: 'ASISK+M3D' }],
      },
    },
  };

  const getVisibleCourses = (specFilter) => Object.values(
    filterGuestPlanData(plansData, { semesterFilter: '5', specFilter, studyModeFilter: 'STAC' }).results,
  ).flatMap((variant) => variant.plan.map((item) => item.name));

  assert.deepEqual(getVisibleCourses('CTS'), ['Kurs CTS', 'Kurs CTS i ISP']);
  assert.deepEqual(getVisibleCourses('ISP'), ['Kurs ISP', 'Kurs CTS i ISP']);
});

test('semester five ISP view includes ISP, CTS+ISP and CTS+IOSI+ISP manual variants', () => {
  const plansData = {
    results: {
      '5|STAC|ISP': {
        plan: [{ name: 'Zajęcia ISP' }],
      },
      '5|STAC|CTS+ISP': {
        plan: [{ name: 'Zajęcia CTS+ISP', specjalnosc: 'ASiSK+M3D' }],
      },
      '5|STAC|CTS+IOSI+ISP': {
        plan: [
          { name: 'Zajęcia potrójnej specjalności', specjalnosc: 'PBDiOU+ASiSK+M3D' },
          { name: 'Nieoznaczone zajęcia z wariantu potrójnego' },
          { name: 'Zajęcia tylko CTS w wariancie potrójnym', specjalnosc: 'ASiSK' },
        ],
      },
    },
  };

  const getVisibleCourses = (filters = {}) => Object.values(
    filterGuestPlanData(plansData, {
      semesterFilter: '5',
      studyModeFilter: 'STAC',
      specFilter: 'ISP',
      ...filters,
    }).results,
  ).flatMap((variant) => variant.plan.map((item) => item.name));

  assert.deepEqual(getVisibleCourses(), [
    'Zajęcia ISP',
    'Zajęcia CTS+ISP',
    'Zajęcia potrójnej specjalności',
    'Nieoznaczone zajęcia z wariantu potrójnego',
  ]);
  assert.deepEqual(getVisibleCourses({ specFilter: 'CTS' }), [
    'Zajęcia CTS+ISP',
    'Zajęcia potrójnej specjalności',
    'Nieoznaczone zajęcia z wariantu potrójnego',
    'Zajęcia tylko CTS w wariancie potrójnym',
  ]);
  assert.deepEqual(getVisibleCourses({ specFilter: 'all' }), [
    'Zajęcia ISP',
    'Zajęcia CTS+ISP',
    'Zajęcia potrójnej specjalności',
    'Nieoznaczone zajęcia z wariantu potrójnego',
    'Zajęcia tylko CTS w wariancie potrójnym',
  ]);
});

test('specialization and direction options omit the all-specializations choice', () => {
  assert.deepEqual(getGuestSpecializationOptions('1', ['INF', 'IDSI', 'Ogólne']), ['INF', 'IDSI']);
  assert.deepEqual(
    getGuestSpecializationOptions('5', ['Ogólne', 'CTS', 'IOSI', 'ISP', 'INF', 'IDSI']),
    ['Ogólne', 'CTS', 'IOSI', 'ISP'],
  );
  assert.equal(getDefaultGuestSpecialization('1', 'CTS'), 'INF');
  assert.equal(getDefaultGuestSpecialization('5', 'IDSI'), 'CTS');
});

test('public timetable scopes unlabelled manual classes to their source specialization', () => {
  const plansData = {
    results: {
      '5|CTS|STAC': {
        plan: [{ name: 'Nieoznaczone zajęcia CTS' }],
      },
      '5|ISP|STAC': {
        plan: [{ name: 'Nieoznaczone zajęcia ISP' }],
      },
      '5|Ogólne|STAC': {
        plan: [{ name: 'Nieoznaczone zajęcia wspólne' }],
      },
    },
  };

  const getVisibleCourses = (specFilter) => Object.values(
    filterGuestPlanData(plansData, { semesterFilter: '5', specFilter, studyModeFilter: 'STAC' }).results,
  ).flatMap((variant) => variant.plan.map((item) => item.name));

  assert.deepEqual(getVisibleCourses('CTS'), [
    'Nieoznaczone zajęcia CTS',
    'Nieoznaczone zajęcia wspólne',
  ]);
  assert.deepEqual(getVisibleCourses('ISP'), [
    'Nieoznaczone zajęcia ISP',
    'Nieoznaczone zajęcia wspólne',
  ]);
  assert.deepEqual(getVisibleCourses('Ogólne'), ['Nieoznaczone zajęcia wspólne']);
});

test('public timetable keeps specialization-tagged courses inside a general variant', () => {
  const filtered = filterGuestPlanData({
    results: {
      '5|Ogólne|STAC': {
        plan: [
          { name: 'Stary przedmiot ASISK', specialization: 'ASiSK' },
          { name: 'Przedmiot z potrójnej specjalności', specialization: 'PBDiOU+ASiSK+M3D' },
          { name: 'Przedmiot wspólny', specialization: '' },
        ],
      },
    },
  });

  assert.deepEqual(
    Object.values(filtered.results).flatMap((variant) => variant.plan.map((item) => item.name)),
    ['Stary przedmiot ASISK', 'Przedmiot z potrójnej specjalności', 'Przedmiot wspólny'],
  );
});
