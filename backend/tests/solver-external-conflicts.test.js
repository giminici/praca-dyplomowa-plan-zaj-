const assert = require('assert');

import('../routes/src/solver.js').then(async ({ buildAndSolve }) => {
  const result = await buildAndSolve({
    zajecia: [{
      id: 1,
      wykladowca_id: 22,
      grupa_id: 1,
      typ: 'wykład',
      durationMinutes: 60,
    }],
    slots: [
      { id: 1, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' },
      { id: 2, dayOfWeek: 'Poniedzialek', startTime: '09:00', endTime: '09:15' },
    ],
    rooms: [{ id: 1, name: 'Sala 1' }],
    externalConflicts: [{
      lessonId: 1,
      day: 'Poniedzialek',
      start: 510,
      end: 540,
    }],
    maxTimeSeconds: 2,
  });

  assert.deepEqual(result.planEntries.map((entry) => entry.slot_id), [2]);
  const report = JSON.parse(result.report.zawartosc);
  assert.equal(report.status, 'OPTIMAL');
  assert.equal(typeof report.objectiveValue, 'number');

  const ungroupedResult = await buildAndSolve({
    zajecia: [
      { id: 11, wykladowca_id: 31, grupa_id: null, typ: 'ćwiczenia', durationMinutes: 30 },
      { id: 12, wykladowca_id: 32, grupa_id: null, typ: 'ćwiczenia', durationMinutes: 30 },
    ],
    slots: [
      { id: 11, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' },
      { id: 12, dayOfWeek: 'Poniedzialek', startTime: '08:15', endTime: '08:30' },
      { id: 13, dayOfWeek: 'Poniedzialek', startTime: '08:30', endTime: '08:45' },
    ],
    rooms: [
      { id: 11, name: 'Sala 1' },
      { id: 12, name: 'Sala 2' },
    ],
    maxTimeSeconds: 2,
  });
  const placedClasses = ungroupedResult.planEntries.map((entry) => {
    const start = entry.slot_id === 11 ? 480 : entry.slot_id === 12 ? 495 : 510;
    return { start, end: start + 30 };
  });
  assert.equal(placedClasses.length, 2);
  assert.ok(
    placedClasses[0].end <= placedClasses[1].start || placedClasses[1].end <= placedClasses[0].start,
    'CP-SAT should not overlap classes when their groups are unassigned',
  );

  const lecturePracticalResult = await buildAndSolve({
    zajecia: [
      { id: 21, wykladowca_id: 41, grupa_id: 1, typ: 'Wykład', durationMinutes: 60 },
      { id: 22, wykladowca_id: 42, grupa_id: 2, typ: 'Laboratorium', durationMinutes: 60 },
    ],
    slots: [
      { id: 21, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' },
      { id: 22, dayOfWeek: 'Poniedzialek', startTime: '09:00', endTime: '09:15' },
    ],
    rooms: [{ id: 21, name: 'Sala 1' }, { id: 22, name: 'Sala 2' }],
    maxTimeSeconds: 2,
  });
  const lecturePracticalSlots = lecturePracticalResult.planEntries.map((entry) => entry.slot_id);
  assert.equal(lecturePracticalSlots.length, 2);
  assert.notEqual(
    lecturePracticalSlots[0],
    lecturePracticalSlots[1],
    'CP-SAT should not schedule a lecture and practical class in the same time slot',
  );

  const alternatingLecturePracticalResult = await buildAndSolve({
    zajecia: [
      { id: 31, wykladowca_id: 51, grupa_id: 1, typ: 'Wykład', durationMinutes: 60, tydzien_od: 1, tydzien_do: 5 },
      { id: 32, wykladowca_id: 52, grupa_id: 2, typ: 'Laboratorium', durationMinutes: 60, tydzien_od: 6, tydzien_do: 10 },
    ],
    slots: [{ id: 31, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' }],
    rooms: [{ id: 31, name: 'Sala 1' }, { id: 32, name: 'Sala 2' }],
    maxTimeSeconds: 2,
  });
  assert.equal(
    alternatingLecturePracticalResult.planEntries.length,
    2,
    'CP-SAT should allow lecture and practical classes in the same slot when they occur in different weeks',
  );

  const differentDayResult = await buildAndSolve({
    zajecia: [
      { id: 41, wykladowca_id: 61, grupa_id: 1, typ: 'Ćwiczenia', durationMinutes: 15 },
      { id: 42, wykladowca_id: 61, grupa_id: 2, typ: 'Ćwiczenia', durationMinutes: 15 },
    ],
    slots: [
      { id: 41, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '08:15' },
      { id: 42, dayOfWeek: 'Wtorek', startTime: '08:00', endTime: '08:15' },
    ],
    rooms: [{ id: 41, name: 'Sala 1' }],
    maxTimeSeconds: 2,
  });
  assert.equal(
    differentDayResult.planEntries.length,
    2,
    'CP-SAT should allow the same lecturer to teach at the same time on different days',
  );
  console.log('solver external conflicts test passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
