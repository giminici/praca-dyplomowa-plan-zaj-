const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db');
const router = require('../routes/plan');

const route = router.stack.find((layer) => layer.route?.path === '/:id/move');
const handler = route?.route.stack[0].handle;

test('conflict resolution moves a database entry when its report variant omits planEntryId', async () => {
  assert.equal(typeof handler, 'function');

  const report = {
    metadata: {},
    results: {
      '1|STAC|A': {
        plan: [{
          courseId: 201,
          day: 'Poniedziałek',
          time: '09:00 - 10:00',
          semester: 1,
          lecturerId: 7,
          name: 'Kurs A',
        }],
      },
    },
  };
  const scheduleRow = {
    id_plan_zajec: 101,
    day_of_week: 'Poniedziałek',
    start_time: '09:00:00',
    end_time: '10:00:00',
    roomId: 3,
    courseId: 201,
    semester: 1,
    studyMode: 'STAC',
    specialization: 'A',
    type: 'laboratorium',
    lecturerId: 7,
    groups: [],
  };
  let updatedReport;
  const client = {
    async query(sql, params) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('SELECT pz.id_plan_zajec, pz.day_of_week')) {
        return { rows: [scheduleRow] };
      }
      if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE')) {
        return { rows: [{ zawartosc: report }] };
      }
      if (sql.includes('SELECT p.id_plan, p.data_utworzenia, r.zawartosc')) {
        return {
          rows: [{ id_plan: 1, data_utworzenia: '2026-11-18T10:00:00Z', zawartosc: report }],
        };
      }
      if (sql.includes('WHERE pz.plan_id = ANY($1::int[])')) {
        return {
          rows: [{
            planId: 1,
            planEntryId: 101,
            courseId: 201,
            day: 'Poniedziałek',
            startTime: '09:00:00',
            endTime: '10:00:00',
            roomId: 3,
            semester: 1,
            studyMode: 'STAC',
            specialization: 'A',
            name: 'Kurs A',
            type: 'laboratorium',
            lecturerId: 7,
            groups: [],
          }],
        };
      }
      if (sql.includes('FROM wykladowca_availability_proposed')) {
        return {
          rows: [{
            semestr_numer: '1',
            tryb_studiow: 'STAC',
            specjalnosc: 'A',
            availability: {
              Poniedziałek: { segments: [{ start: '09:00', end: '10:00' }] },
            },
          }],
        };
      }
      if (sql.includes('UPDATE plan_zajec')) return { rowCount: 1, rows: [] };
      if (sql.includes('UPDATE raport SET zawartosc')) {
        updatedReport = JSON.parse(params[1]);
        return { rowCount: 1, rows: [] };
      }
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
        courseId: 201,
        planEntryId: 101,
        previousDay: 'Poniedziałek',
        previousStartTime: '09:00',
        day: 'Wtorek',
        startTime: '11:00',
        validateConflictResolution: true,
        planKey: '1|STAC|A',
      },
    }, response);

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.day, 'Wtorek');
    assert.equal(body.time, '11:00 - 12:00');
    assert.equal(updatedReport.results['1|STAC|A'].plan[0].day, 'Wtorek');
    assert.equal(updatedReport.results['1|STAC|A'].plan[0].time, '11:00 - 12:00');
  } finally {
    pool.connect = originalConnect;
  }
});

test('adjacent relocation accepts adjacent and 15-minute-gap placements', async () => {
  assert.equal(typeof handler, 'function');

  const report = {
    metadata: {},
    results: {
      '1|STAC|': {
        plan: [
          {
            planEntryId: 101,
            courseId: 201,
            day: 'Poniedziałek',
            time: '09:00 - 10:00',
            semester: 1,
            lecturerId: 7,
            name: 'Kurs A',
          },
          {
            planEntryId: 102,
            courseId: 202,
            day: 'Poniedziałek',
            time: '10:00 - 11:00',
            semester: 1,
            lecturerId: 8,
            name: 'Kurs B',
          },
        ],
      },
    },
  };
  const scheduleRow = {
    id_plan_zajec: 101,
    day_of_week: 'Poniedziałek',
    start_time: '09:00:00',
    end_time: '10:00:00',
    roomId: 3,
    courseId: 201,
    semester: 1,
    studyMode: 'STAC',
    specialization: '',
    type: 'laboratorium',
    lecturerId: 7,
    groups: [],
  };

  const run = async (startTime, adjacentEntryId = 102, movingPlanEntryId = 101) => {
    const calls = [];
    const client = {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('SELECT pz.id_plan_zajec, pz.day_of_week')) return { rows: [scheduleRow] };
        if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE')) {
          return { rows: [{ zawartosc: report }] };
        }
        if (sql.includes('WHERE pz.plan_id = ANY($1::int[])')) {
          return {
            rows: [
              {
                planId: 1,
                planEntryId: movingPlanEntryId,
                courseId: 201,
                day: 'Poniedziałek',
                startTime: '09:00:00',
                endTime: '10:00:00',
                time: '09:00 - 10:00',
              },
              {
                planId: 1,
                planEntryId: 102,
                courseId: 202,
                day: 'Poniedziałek',
                startTime: '10:00:00',
                endTime: '11:00:00',
                time: '10:00 - 11:00',
              },
            ],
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
          courseId: 201,
          planEntryId: 101,
          previousDay: 'Poniedziałek',
          previousStartTime: '09:00',
          day: 'Poniedziałek',
          startTime,
          adjacentPlacement: true,
          ...(adjacentEntryId != null ? { adjacentToPlanEntryId: adjacentEntryId } : {}),
          planKey: '1|STAC|',
        },
      }, response);
      return { status, body, calls };
    } finally {
      pool.connect = originalConnect;
    }
  };

  const valid = await run('08:45');
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal(valid.body.time, '08:45 - 09:45');

  const validWithoutEntryId = await run('08:45', null);
  assert.equal(validWithoutEntryId.status, 200, JSON.stringify(validWithoutEntryId.body));

  const validWithStaleEntryId = await run('08:45', null, 999);
  assert.equal(validWithStaleEntryId.status, 200, JSON.stringify(validWithStaleEntryId.body));

  const exactAdjacent = await run('09:00');
  assert.equal(exactAdjacent.status, 200, JSON.stringify(exactAdjacent.body));
  assert.equal(exactAdjacent.body.time, '09:00 - 10:00');
});

test('ordinary moves allow overlapping placements and resource conflicts for red highlighting', async () => {
  const movingEntry = {
    planEntryId: 101,
    courseId: 201,
    day: 'Poniedziałek',
    time: '09:00 - 10:00',
    semester: 1,
    lecturerId: 7,
    roomId: 3,
    groups: [],
    name: 'Kurs A',
    type: 'laboratorium',
  };
  const movingRow = {
    id_plan_zajec: 101,
    day_of_week: 'Poniedziałek',
    start_time: '09:00:00',
    end_time: '10:00:00',
    roomId: 3,
    courseId: 201,
    semester: 1,
    studyMode: 'STAC',
    specialization: '',
    type: 'laboratorium',
    lecturerId: 7,
    groups: [],
  };

  const run = async (otherLecturerId) => {
    const report = {
      metadata: { manual: true },
      results: {
        '1|STAC|': {
          plan: [
            movingEntry,
            {
              planEntryId: 102,
              courseId: 202,
              day: 'Poniedziałek',
              time: '09:15 - 10:15',
              semester: 1,
              lecturerId: otherLecturerId,
              roomId: 4,
              groups: [],
              name: 'Kurs B',
              type: 'laboratorium',
            },
          ],
        },
      },
    };
    const scheduleRows = [
      {
        planId: 1,
        planEntryId: 101,
        courseId: 201,
        day: 'Poniedziałek',
        startTime: '09:00:00',
        endTime: '10:00:00',
        time: '09:00 - 10:00',
        roomId: 3,
        semester: 1,
        studyMode: 'STAC',
        specialization: '',
        type: 'laboratorium',
        lecturerId: 7,
        groups: [],
      },
      {
        planId: 1,
        planEntryId: 102,
        courseId: 202,
        day: 'Poniedziałek',
        startTime: '09:15:00',
        endTime: '10:15:00',
        time: '09:15 - 10:15',
        roomId: 4,
        semester: 1,
        studyMode: 'STAC',
        specialization: '',
        type: 'laboratorium',
        lecturerId: otherLecturerId,
        groups: [],
      },
    ];
    const calls = [];
    const client = {
      async query(sql) {
        calls.push(sql);
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('SELECT pz.id_plan_zajec, pz.day_of_week')) return { rows: [movingRow] };
        if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1 FOR UPDATE')) {
          return { rows: [{ zawartosc: report }] };
        }
        if (sql.includes('WHERE pz.plan_id = ANY($1::int[])')) return { rows: scheduleRows };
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
          courseId: 201,
          planEntryId: 101,
          previousDay: 'Poniedziałek',
          previousStartTime: '09:00',
          day: 'Poniedziałek',
          startTime: '09:30',
        },
      }, response);
      return { status, body, calls };
    } finally {
      pool.connect = originalConnect;
    }
  };

  const independentOverlap = await run(8);
  assert.equal(independentOverlap.status, 200, JSON.stringify(independentOverlap.body));
  assert.ok(independentOverlap.calls.some((sql) => sql.includes('UPDATE plan_zajec')));

  const lecturerConflict = await run(7);
  assert.equal(lecturerConflict.status, 200, JSON.stringify(lecturerConflict.body));
  assert.ok(lecturerConflict.calls.some((sql) => sql.includes('UPDATE plan_zajec')));
});
