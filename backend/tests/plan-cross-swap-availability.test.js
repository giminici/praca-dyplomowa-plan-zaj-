const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db');
const router = require('../routes/plan');

const route = router.stack.find((layer) => layer.route?.path === '/:id/swap-between-plans');
const handler = route?.route.stack[0].handle;

test('cross-plan swap is not blocked by lecturer availability', async () => {
  assert.equal(typeof handler, 'function');

  const sourceReport = {
    metadata: { semester: '1', studyMode: 'STAC', specialization: 'INF' },
    results: {
      '1|STAC|INF': {
        plan: [{
          planEntryId: 101,
          courseId: 201,
          name: 'Zajęcia źródłowe',
          day: 'Poniedziałek',
          time: '09:00 - 10:00',
          semester: 1,
          studyMode: 'STAC',
          specialization: 'INF',
        }],
      },
    },
  };
  const targetReport = {
    metadata: { semester: '1', studyMode: 'STAC', specialization: 'INF' },
    results: {
      '1|STAC|INF': {
        plan: [{
          planEntryId: 202,
          courseId: 302,
          name: 'Zajęcia blokujące',
          day: 'Poniedziałek',
          time: '10:00 - 11:00',
          semester: 1,
          studyMode: 'STAC',
          specialization: 'INF',
        }],
      },
    },
  };
  const scheduleRows = [
    {
      id_plan_zajec: 101,
      plan_id: 1,
      day_of_week: 'Poniedziałek',
      start_time: '09:00:00',
      end_time: '10:00:00',
      roomId: 11,
      courseId: 201,
      semester: 1,
      studyMode: 'STAC',
      specialization: 'INF',
      type: 'laboratorium',
      lecturerId: 7,
      groups: [],
    },
    {
      id_plan_zajec: 202,
      plan_id: 2,
      day_of_week: 'Poniedziałek',
      start_time: '10:00:00',
      end_time: '11:00:00',
      roomId: 22,
      courseId: 302,
      semester: 1,
      studyMode: 'STAC',
      specialization: 'INF',
      type: 'laboratorium',
      lecturerId: 8,
      groups: [],
    },
  ];
  let availabilityQueries = 0;
  const client = {
    async query(sql) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [] };
      }
      if (sql.includes('SELECT pz.id_plan_zajec, pz.plan_id')) {
        return { rows: scheduleRows };
      }
      if (sql.includes('SELECT plan_id_fk, zawartosc')) {
        return {
          rows: [
            { plan_id_fk: 1, zawartosc: sourceReport },
            { plan_id_fk: 2, zawartosc: targetReport },
          ],
        };
      }
      if (sql.includes('SELECT p.id_plan, p.data_utworzenia, r.zawartosc')) {
        return {
          rows: [
            { id_plan: 1, data_utworzenia: '2026-11-18T10:00:00Z', zawartosc: sourceReport },
            { id_plan: 2, data_utworzenia: '2026-11-18T11:00:00Z', zawartosc: targetReport },
          ],
        };
      }
      if (sql.includes('FROM plan_zajec pz')) return { rows: [] };
      if (sql.includes('FROM wykladowca_availability_proposed')) {
        availabilityQueries += 1;
        return {
          rows: [{
            semestr_numer: '1',
            tryb_studiow: 'STAC',
            specjalnosc: 'INF',
            availability: {
              Poniedziałek: { segments: [{ start: '08:00', end: '09:00' }] },
            },
          }],
        };
      }
      if (sql.includes('UPDATE plan_zajec')) return { rowCount: 1, rows: [] };
      if (sql.includes('UPDATE raport SET zawartosc')) return { rowCount: 1, rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };

  const originalConnect = pool.connect;
  pool.connect = async () => client;
  try {
    let status = 200;
    let body;
    const response = {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        body = value;
        return this;
      },
    };

    await handler({
      params: { id: '1' },
      body: {
        otherPlanId: 2,
        sourcePlanKey: '1|STAC|INF',
        targetPlanKey: '1|STAC|INF',
        sourcePlanEntryId: 101,
        targetPlanEntryId: 202,
        sourceDay: 'Poniedziałek',
        sourceStartTime: '10:00',
        targetDay: 'Wtorek',
        targetStartTime: '11:00',
      },
    }, response);

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(availabilityQueries, 2);
    assert.deepEqual(body.entries.map(({ planId, day, time }) => ({ planId, day, time })), [
      { planId: 1, day: 'Poniedziałek', time: '10:00 - 11:00' },
      { planId: 2, day: 'Wtorek', time: '11:00 - 12:00' },
    ]);
  } finally {
    pool.connect = originalConnect;
  }
});
