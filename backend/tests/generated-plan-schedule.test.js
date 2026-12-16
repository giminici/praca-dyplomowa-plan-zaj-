const test = require('node:test');
const assert = require('node:assert/strict');
const { getCurrentGeneratedPlanLecturerEntries, getGeneratedPlanLecturerEntries } = require('../common/generated-plan-schedule');

test('generated lecturer entries include matching scheduled classes from report data', () => {
  const entries = getGeneratedPlanLecturerEntries([{
    zawartosc: {
      results: {
        '1|Ogólne|STAC': {
          plan: [
            { sourceId: 12, courseId: 12001, day: 'Poniedziałek', time: '08:00 - 09:30' },
            { sourceId: 13, courseId: 13, day: 'Wtorek', time: '10:15 - 11:00' },
          ],
        },
      },
    },
  }], [12]);

  assert.deepEqual(entries, [{
    day: 'Poniedziałek',
    startTime: '08:00',
    endTime: '09:30',
  }]);
});

test('generated lecturer entries exclude manual reports and ignore duplicate variants', () => {
  const entries = getGeneratedPlanLecturerEntries([
    {
      zawartosc: {
        results: {
          '1|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Poniedziałek', time: '08:00 - 09:30' }],
          },
          '1|INF|STAC': {
            plan: [{ courseId: 12, day: 'Poniedziałek', time: '08:00 - 09:30' }],
          },
        },
      },
    },
    {
      zawartosc: {
        metadata: { manual: true },
        results: {
          '1|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Środa', time: '12:00 - 13:00' }],
          },
        },
      },
    },
  ], [12]);

  assert.deepEqual(entries, [{
    day: 'Poniedziałek',
    startTime: '08:00',
    endTime: '09:30',
  }]);
});

test('current generated lecturer entries exclude older generated plans', () => {
  const entries = getCurrentGeneratedPlanLecturerEntries([
    {
      id_plan: 10,
      data_utworzenia: '2026-10-01',
      zawartosc: {
        results: {
          '1|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Poniedziałek', time: '08:00 - 09:30' }],
          },
        },
      },
    },
    {
      id_plan: 11,
      data_utworzenia: '2026-10-20',
      zawartosc: {
        results: {
          '1|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Wtorek', time: '10:00 - 11:30' }],
          },
        },
      },
    },
  ], [12]);

  assert.deepEqual(entries, [{
    day: 'Wtorek',
    startTime: '10:00',
    endTime: '11:30',
    semester: '1',
  }]);
});

test('current generated lecturer entries include matching schedules from every semester in the selected mode', () => {
  const entries = getCurrentGeneratedPlanLecturerEntries([
    {
      id_plan: 13,
      data_utworzenia: '2026-10-20',
      zawartosc: {
        results: {
          '1|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Poniedziałek', time: '08:00 - 09:30' }],
          },
          '3|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Wtorek', time: '10:00 - 11:30' }],
          },
          '1|Ogólne|NSTAC': {
            plan: [{ courseId: 12, day: 'Sobota', time: '12:00 - 13:30' }],
          },
        },
      },
    },
  ], [12], { studyMode: 'STAC' });

  assert.deepEqual(entries, [
    { day: 'Poniedziałek', startTime: '08:00', endTime: '09:30', semester: '1' },
    { day: 'Wtorek', startTime: '10:00', endTime: '11:30', semester: '3' },
  ]);
});

test('current generated lecturer entries can be scoped to a semester and study mode', () => {
  const entries = getCurrentGeneratedPlanLecturerEntries([
    {
      id_plan: 12,
      data_utworzenia: '2026-10-20',
      zawartosc: {
        results: {
          '1|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Poniedziałek', time: '08:00 - 09:30' }],
          },
          '3|Ogólne|STAC': {
            plan: [{ courseId: 12, day: 'Wtorek', time: '10:00 - 11:30' }],
          },
          '1|Ogólne|NSTAC': {
            plan: [{ courseId: 12, day: 'Sobota', time: '12:00 - 13:30' }],
          },
        },
      },
    },
  ], [12], { semester: '1', studyMode: 'STAC' });

  assert.deepEqual(entries, [{
    day: 'Poniedziałek',
    startTime: '08:00',
    endTime: '09:30',
    semester: '1',
  }]);
});
