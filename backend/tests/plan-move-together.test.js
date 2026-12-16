const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db');
const router = require('../routes/plan');

const route = router.stack.find((layer) => (
  Array.isArray(layer.route?.path) && layer.route.path.includes('/:id/move-together')
));
const handler = route?.route.stack[0].handle;

const createEntry = ({
  id,
  courseId,
  day,
  startTime,
  lecturerId,
  roomId,
}) => ({
  id_plan_zajec: id,
  planEntryId: id,
  planId: 1,
  courseId,
  day_of_week: day,
  day,
  start_time: `${startTime}:00`,
  end_time: `${String(Number(startTime.slice(0, 2)) + 1).padStart(2, '0')}:${startTime.slice(3)}:00`,
  roomId,
  semester: 1,
  studyMode: 'STAC',
  specialization: '',
  type: 'laboratorium',
  lecturerId,
  groups: [`G${courseId}`],
  name: `Kurs ${courseId}`,
  time: `${startTime} - ${String(Number(startTime.slice(0, 2)) + 1).padStart(2, '0')}:${startTime.slice(3)}`,
});

const createReport = (entries) => ({
  metadata: { manual: true, semester: 1, studyMode: 'STAC', specialization: '' },
  results: {
    '1|STAC|': {
      plan: entries.map((entry) => ({
        planEntryId: entry.id_plan_zajec,
        courseId: entry.courseId,
        day: entry.day,
        time: entry.time,
        semester: entry.semester,
        studyMode: entry.studyMode,
        specialization: entry.specialization,
        type: entry.type,
        lecturerId: entry.lecturerId,
        roomId: entry.roomId,
        groups: entry.groups,
        name: entry.name,
      })),
    },
  },
});

const runMoveTogether = async ({
  conflict,
  randomizeBlocker = false,
  availabilityDeclared = true,
  preventParallel = false,
}) => {
  const first = createEntry({
    id: 101, courseId: 201, day: 'Poniedziałek', startTime: '09:00', lecturerId: 7, roomId: 3,
  });
  const second = createEntry({
    id: 102, courseId: 202, day: 'Wtorek', startTime: '09:00', lecturerId: 7, roomId: 4,
  });
  const third = createEntry({
    id: 103,
    courseId: 203,
    day: conflict ? 'Środa' : 'Piątek',
    startTime: '11:00',
    lecturerId: conflict ? 7 : 9,
    roomId: 5,
  });
  const entries = [first, second, third];
  const report = createReport(entries);
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('SELECT pz.id_plan_zajec, pz.day_of_week')) {
        return { rows: [first, second] };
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
        return { rows: entries };
      }
      if (sql.includes('FROM wykladowca_availability_proposed')) {
        if (!randomizeBlocker || !availabilityDeclared) return { rows: [] };
        const weekdays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
        return {
          rows: [{
            semestr_numer: '1',
            tryb_studiow: 'STAC',
            specjalnosc: '',
            is_proposed: true,
            availability: Object.fromEntries(weekdays.map((day) => [
              day,
              { segments: [{ start: '07:00', end: '21:00' }] },
            ])),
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
        planEntryIds: [first.id_plan_zajec, second.id_plan_zajec],
        destinations: [
          { day: 'Środa', startTime: '11:00' },
          ...(!randomizeBlocker ? [{ day: 'Piątek', startTime: '11:00' }] : []),
        ],
        ...(randomizeBlocker ? { randomizeBlocker: true } : {}),
        ...(preventParallel ? { preventParallel: true } : {}),
      },
    }, response);
    return { status, body, calls };
  } finally {
    pool.connect = originalConnect;
  }
};

test('atomic relocation allows occupied destinations for red collision highlighting', async () => {
  assert.equal(typeof handler, 'function');

  const result = await runMoveTogether({ conflict: true });

  assert.equal(result.status, 200);
  assert.equal(result.body.entries.length, 2);
  assert.equal(result.calls.filter(({ sql }) => sql.includes('UPDATE plan_zajec')).length, 2);
  assert.ok(result.calls.some(({ sql }) => sql === 'COMMIT'));
});

test('atomic relocation saves both placements together when they are still available', async () => {
  const result = await runMoveTogether({ conflict: false });
  const updates = result.calls.filter(({ sql }) => sql.includes('UPDATE plan_zajec'));
  const beginIndex = result.calls.findIndex(({ sql }) => sql === 'BEGIN');
  const commitIndex = result.calls.findIndex(({ sql }) => sql === 'COMMIT');

  assert.equal(result.status, 200);
  assert.equal(result.body.entries.length, 2);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates.map(({ params }) => [params[2], params[3]]), [
    ['Środa', '11:00'],
    ['Piątek', '11:00'],
  ]);
  assert.ok(beginIndex < result.calls.indexOf(updates[0]));
  assert.ok(commitIndex > result.calls.indexOf(updates[1]));
});

test('manual relocation allows parallel blocks so they can be shown beside each other', async () => {
  const result = await runMoveTogether({ conflict: false, preventParallel: true });

  assert.equal(result.status, 200);
  assert.equal(result.calls.filter(({ sql }) => sql.includes('UPDATE plan_zajec')).length, 2);
});

test('random relocation selects a conflict-free slot inside submitted availability', async () => {
  const result = await runMoveTogether({ conflict: false, randomizeBlocker: true });

  assert.equal(result.status, 200);
  const blockerDestination = result.body.entries[1];
  const [startTime, endTime] = blockerDestination.time.split(' - ');
  assert.ok(['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela']
    .includes(blockerDestination.day));
  assert.ok(startTime >= '07:00' && endTime <= '21:00');
  assert.notDeepEqual(
    { day: blockerDestination.day, startTime },
    { day: 'Wtorek', startTime: '09:00' }
  );
  assert.notDeepEqual(
    { day: blockerDestination.day, startTime },
    { day: 'Piątek', startTime: '11:00' }
  );
  assert.equal(result.calls.filter(({ sql }) => sql.includes('UPDATE plan_zajec')).length, 2);
});

test('random relocation refuses to invent a time without submitted availability', async () => {
  const result = await runMoveTogether({
    conflict: false,
    randomizeBlocker: true,
    availabilityDeclared: false,
  });

  assert.equal(result.status, 409);
  assert.match(result.body.error, /nie zgłosił dostępnych godzin/);
  assert.equal(result.calls.filter(({ sql }) => sql.includes('UPDATE plan_zajec')).length, 0);
});
