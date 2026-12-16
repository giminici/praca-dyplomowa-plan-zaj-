const assert = require('node:assert/strict');
const { solveSchedule } = require('../common/scheduler');

const run = async () => {
  const rooms = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const roomCapacities = { 1: 20, 2: 40, 3: 60 };
  const item = {
    id: 101,
    name: 'Przedmiot',
    duration: 60,
    semestr: '1',
    tryb: 'STAC',
    type: 'Laboratorium',
    lecturerId: 1,
    group: ['G1'],
    students: new Set(Array.from({ length: 35 }, (_, index) => index + 1)),
  };
  const scheduled = solveSchedule(
    [item],
    ['Poniedzialek'],
    { Poniedzialek: [480] },
    {},
    {},
    rooms.map((room) => room.id),
    {},
    24 * 60,
    roomCapacities
  );

  assert.equal(scheduled.plan.length, 1);
  assert.equal(scheduled.plan[0].roomId, 2, 'Powinna być wybrana najmniejsza sala, która pomieści grupę');

  const fixedRoomPlan = solveSchedule(
    [{ ...item, roomId: 1 }],
    ['Poniedzialek'],
    { Poniedzialek: [480] },
    {},
    {},
    rooms.map((room) => room.id),
    {},
    24 * 60,
    roomCapacities
  );
  assert.equal(fixedRoomPlan.plan.length, 0, 'Zajęcia nie powinny zostać przypisane do za małej, wymaganej sali');
  assert.equal(fixedRoomPlan.unscheduled.length, 1);

  const { buildAndSolve } = await import('../routes/src/solver.js');
  const cpSatResult = await buildAndSolve({
    zajecia: [{
      id: 101,
      typ: 'Laboratorium',
      wykladowca_id: 1,
      grupa_id: 1,
      durationMinutes: 60,
      studentCount: 35,
    }],
    slots: [{ id: 1, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' }],
    rooms: [
      { id: 1, name: 'Sala mała', capacity: 20 },
      { id: 2, name: 'Sala duża', capacity: 40 },
    ],
    maxTimeSeconds: 2,
  });

  assert.equal(cpSatResult.planEntries.length, 1);
  assert.equal(cpSatResult.planEntries[0].sala_id, 2, 'CP-SAT również musi respektować pojemność sal');

  const cpSatNoSuitableRoom = await buildAndSolve({
    zajecia: [{
      id: 102,
      typ: 'Laboratorium',
      wykladowca_id: 2,
      grupa_id: 2,
      durationMinutes: 60,
      studentCount: 35,
    }],
    slots: [{ id: 1, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' }],
    rooms: [{ id: 1, name: 'Sala mała', capacity: 20 }],
    maxTimeSeconds: 2,
  });
  assert.equal(cpSatNoSuitableRoom.planEntries.length, 0, 'CP-SAT nie może przypisać grupy do zbyt małej sali');
  console.log('Room assignment capacity tests passed');
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
