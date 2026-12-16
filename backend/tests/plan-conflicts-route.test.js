const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db');
const router = require('../routes/plan');

const route = router.stack.find((layer) => layer.route?.path === '/:id/check-conflicts');
const handler = route?.route.stack[0].handle;
const structuredRoute = router.stack.find((layer) => layer.route?.path === '/structured/:id');
const structuredHandler = structuredRoute?.route.stack[0].handle;
const studentRoute = router.stack.find((layer) => layer.route?.path === '/student/:studentId');
const studentHandler = studentRoute?.route.stack[0].handle;

test('structured plan resolves a database entry ID for suffixed course IDs', async () => {
  const originalQuery = pool.query;
  const report = {
    results: {
      '2|STAC|A': {
        plan: [{
          courseId: '301-2',
          name: 'Kurs z raportu',
          day: 'Poniedziałek',
          time: '09:00 - 10:00',
        }],
      },
    },
  };
  pool.query = async (sql, params) => {
    if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1')) {
      return { rows: [{ zawartosc: report }] };
    }
    if (sql.includes('FROM plan_zajec pz')) {
      assert.deepEqual(params, [7, [], [301]]);
      return {
        rows: [{
          planEntryId: 702,
          courseId: 301,
          day: 'Poniedziałek',
          startTime: '09:00:00',
          lecturerId: 12,
          lecturer: 'Prowadzący',
        }],
      };
    }
    if (sql.includes('FROM grupa ge')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };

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

    await structuredHandler({
      params: { id: '7' },
      query: { planKey: '2|STAC|A' },
    }, response);

    assert.equal(status, 200);
    assert.equal(body['2|STAC|A'].plan[0].planEntryId, 702);
  } finally {
    pool.query = originalQuery;
  }
});

test('conflict check accepts all variants and returns a structured empty result', async () => {
  assert.equal(typeof handler, 'function');

  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1')) {
      return {
        rows: [{
          zawartosc: {
            results: {
              '1|STAC|A': { plan: [] },
              '2|STAC|B': { plan: [] },
            },
          },
        }],
      };
    }
    if (sql.includes('SELECT p.id_plan, p.data_utworzenia')) return { rows: [] };
    if (sql.includes('WHERE pz.plan_id = ANY($1::int[])')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };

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

    await handler({ params: { id: '1' }, body: { planKey: '__all__' } }, response);

    assert.equal(status, 200);
    assert.deepEqual(body, {
      checkedEntries: 0,
      summary: { critical: 0, warnings: 0 },
      conflicts: [],
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('conflict check omits lecturer availability warnings', async () => {
  const originalQuery = pool.query;
  const report = {
    results: {
      '1|STAC|A': {
        plan: [{
          planEntryId: 101,
          courseId: 201,
          name: 'Kurs A',
          day: 'Poniedziałek',
          time: '09:00 - 10:00',
          semester: 1,
          studyMode: 'STAC',
          specialization: 'A',
        }],
      },
    },
  };
  pool.query = async (sql) => {
    if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1')) {
      return { rows: [{ zawartosc: report }] };
    }
    if (sql.includes('SELECT p.id_plan, p.data_utworzenia')) return { rows: [] };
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
            Poniedzialek: { enabled: true, segments: [{ start: '10:00', end: '12:00' }] },
          },
        }],
      };
    }
    if (sql.includes('FROM plan_zajec pz')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };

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

    await handler({ params: { id: '1' }, body: { planKey: '1|STAC|A' } }, response);

    assert.equal(status, 200);
    assert.deepEqual(body.summary, { critical: 0, warnings: 0 });
    assert.deepEqual(body.conflicts, []);
  } finally {
    pool.query = originalQuery;
  }
});

test('student current-only view uses the published plan version', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('SELECT zajecia_id FROM grupa WHERE student_id = $1')) {
      return { rows: [{ zajecia_id: 501 }] };
    }
    if (sql.includes('FROM plan p') && sql.includes('JOIN raport r')) {
      return {
        rows: [
          {
            id_plan: 31,
            data_utworzenia: '2026-10-21T00:00:00Z',
            zawartosc: { results: { '5|STAC|CTS': { plan: [{ courseId: 501, name: 'Nowszy wariant' }] } }, metadata: {} },
          },
          {
            id_plan: 30,
            data_utworzenia: '2026-10-20T00:00:00Z',
            zawartosc: {
              results: { '5|STAC|CTS': { plan: [{ courseId: 501, name: 'Opublikowany wariant' }] } },
              metadata: {
                publishedSelections: [{
                  planId: 30,
                  planKey: '5|STAC|CTS',
                  semester: '5',
                  studyMode: 'STAC',
                  specialization: 'CTS',
                }],
              },
            },
          },
        ],
      };
    }
    if (sql.includes('FROM global_plan_day_overrides')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    let body;
    const response = {
      status() { return this; },
      json(value) { body = value; return this; },
    };
    await studentHandler({
      params: { studentId: '42' },
      query: { currentOnly: 'true', semester: '5' },
    }, response);

    assert.equal(body.results['5|STAC|CTS'].plan[0].name, 'Opublikowany wariant');
  } finally {
    pool.query = originalQuery;
  }
});

test('conflict check finds overlapping entries in another current plan', async () => {
  const originalQuery = pool.query;
  const targetReport = {
    results: {
      '2|STAC|A': {
        plan: [{
          planEntryId: 101,
          courseId: 201,
          name: 'Kurs A',
          day: 'Poniedziałek',
          time: '09:00 - 10:00',
          semester: 2,
          studyMode: 'STAC',
          specialization: 'A',
        }],
      },
    },
  };
  const otherReport = {
    results: {
      '2|STAC|B': {
        plan: [
          {
            planEntryId: 202,
            courseId: 302,
            name: 'Kurs B',
            day: 'Poniedziałek',
            time: '09:30 - 10:30',
            semester: 2,
            studyMode: 'STAC',
            specialization: 'B',
          },
          {
            planEntryId: 203,
            courseId: 303,
            name: 'Kurs C',
            day: 'Poniedziałek',
            time: '09:30 - 10:30',
            semester: 2,
            studyMode: 'STAC',
            specialization: 'B',
          },
        ],
      },
    },
  };
  pool.query = async (sql) => {
    if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1')) {
      return { rows: [{ zawartosc: targetReport }] };
    }
    if (sql.includes('SELECT p.id_plan, p.data_utworzenia')) {
      return {
        rows: [
          { id_plan: 1, data_utworzenia: '2026-01-02T10:00:00Z', zawartosc: targetReport },
          { id_plan: 2, data_utworzenia: '2026-01-01T10:00:00Z', zawartosc: otherReport },
        ],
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
          semester: 2,
          studyMode: 'STAC',
          specialization: 'A',
          lecturerId: 7,
          groups: [],
        }],
      };
    }
    if (sql.includes('pz.start_time < $2::time')) {
      return {
        rows: [
          {
            planId: 2,
            entryId: 202,
            courseId: 302,
            day: 'Poniedziałek',
            startTime: '09:30:00',
            endTime: '10:30:00',
            roomId: 8,
            semester: 2,
            studyMode: 'STAC',
            specialization: 'B',
            lecturerId: 7,
            groups: [],
            name: 'Kurs B',
          },
          {
            planId: 2,
            entryId: 203,
            courseId: 303,
            day: 'Poniedziałek',
            startTime: '09:30:00',
            endTime: '10:30:00',
            roomId: 9,
            semester: 2,
            studyMode: 'STAC',
            specialization: 'B',
            lecturerId: 7,
            groups: [],
            name: 'Kurs C',
          },
        ],
      };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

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

    await handler({ params: { id: '1' }, body: { planKey: '2|STAC|A' } }, response);

    assert.equal(status, 200);
    assert.equal(body.summary.critical, 2);
    assert.equal(body.conflicts.length, 2);
    assert.deepEqual(
      body.conflicts.map((conflict) => conflict.conflictPlanEntryId).sort(),
      [202, 203]
    );
    assert.ok(body.conflicts.every((conflict) => conflict.planId === 2));
    assert.ok(body.conflicts.every((conflict) => conflict.resources.includes('prowadzący')));
  } finally {
    pool.query = originalQuery;
  }
});
