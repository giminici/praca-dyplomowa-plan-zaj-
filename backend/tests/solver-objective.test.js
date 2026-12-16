const assert = require('assert');

import('../routes/src/solver.js').then(async ({ buildAndSolve }) => {
  const makeSlots = (days, firstId = 1, slotCount = 16) => days.flatMap((day, dayIndex) => (
    Array.from({ length: slotCount }, (_, index) => {
      const start = 8 * 60 + index * 15;
      const formatTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      return {
        id: firstId + dayIndex * 16 + index,
        dayOfWeek: day,
        startTime: formatTime(start),
        endTime: formatTime(start + 15),
      };
    })
  ));
  const result = await buildAndSolve({
    zajecia: [{
      id: 1,
      wykladowca_id: 22,
      grupa_id: 1,
      typ: 'wykład',
      durationMinutes: 60,
      preferredStart: 540,
    }],
    slots: makeSlots(['Wtorek', 'Poniedzialek']),
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: {
      preferredDays: ['Poniedzialek'],
      latePreference: 0,
      preferredStartWeight: 1,
    },
    solutionHint: [{ lessonId: 1, slotId: 1, roomId: 1 }],
    maxTimeSeconds: 2,
  });
  const report = JSON.parse(result.report.zawartosc);

  assert.deepEqual(result.planEntries.map((entry) => entry.day_of_week), ['Poniedzialek']);
  assert.equal(report.objectiveValue, 0);
  assert.equal(report.solverObjectiveValue, report.objectiveValue);
  assert.equal(report.solverObjectiveSource, 'cp-sat');

  const windowSlots = makeSlots(['Poniedzialek']);
  const windowResult = await buildAndSolve({
    zajecia: [
      { id: 10, wykladowca_id: 22, durationMinutes: 60 },
      { id: 11, wykladowca_id: 22, durationMinutes: 60 },
    ],
    slots: windowSlots,
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: { windowPreference: 100, latePreference: 0, spreadPreference: 0 },
    maxTimeSeconds: 2,
  });
  const windowReport = JSON.parse(windowResult.report.zawartosc);
  assert.equal(windowReport.objectiveBreakdown.windowGapPenalty, 0);
  const windowStarts = windowResult.planEntries
    .map((entry) => windowSlots.find((slot) => slot.id === entry.slot_id).startTime)
    .map((time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)))
    .sort((left, right) => left - right);
  assert.equal(windowStarts.length, 2);
  assert.ok(windowStarts[1] - (windowStarts[0] + 60) <= 15);

  const spreadResult = await buildAndSolve({
    zajecia: [
      { id: 20, wykladowca_id: 22, durationMinutes: 60 },
      { id: 21, wykladowca_id: 22, durationMinutes: 60 },
    ],
    slots: makeSlots(['Poniedzialek', 'Wtorek']),
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: { windowPreference: 0, latePreference: 0, spreadPreference: 100 },
    maxTimeSeconds: 2,
  });
  const spreadReport = JSON.parse(spreadResult.report.zawartosc);
  assert.equal(spreadReport.objectiveBreakdown.spreadPenalty, 0);
  assert.equal(new Set(spreadResult.planEntries.map((entry) => entry.day_of_week)).size, 2);

  const zeroWeightsResult = await buildAndSolve({
    zajecia: [{ id: 30, wykladowca_id: 22, durationMinutes: 60 }],
    slots: makeSlots(['Poniedzialek', 'Wtorek']),
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: { windowPreference: 0, latePreference: 0, spreadPreference: 0 },
    maxTimeSeconds: 2,
  });
  const zeroWeightsReport = JSON.parse(zeroWeightsResult.report.zawartosc);
  assert.equal(zeroWeightsReport.objectiveBreakdown.windowGapPenalty, 0);
  assert.equal(zeroWeightsReport.objectiveBreakdown.spreadPenalty, 0);
  assert.equal(zeroWeightsReport.objectiveBreakdown.lateHourPenalty, 0);

  const preferredTimeSlots = makeSlots(['Poniedzialek'], 1, 52);
  const preferredTimeResult = await buildAndSolve({
    zajecia: [{ id: 31, wykladowca_id: 22, durationMinutes: 60 }],
    slots: preferredTimeSlots,
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: {
      preferredTimeRange: { start: 16 * 60, end: 21 * 60 },
      windowPreference: 0,
      spreadPreference: 0,
    },
    maxTimeSeconds: 2,
  });
  const preferredTimeStart = preferredTimeSlots.find(
    (slot) => slot.id === preferredTimeResult.planEntries[0].slot_id
  ).startTime;
  assert.ok(preferredTimeStart >= '16:00');
  assert.equal(JSON.parse(preferredTimeResult.report.zawartosc).objectiveBreakdown.lateHourPenalty, 0);

  const maxWindowSlots = makeSlots(['Poniedzialek'], 1, 49);
  const maxWindowResult = await buildAndSolve({
    zajecia: [
      { id: 32, wykladowca_id: 22, student_ids: [101], durationMinutes: 15 },
      { id: 33, wykladowca_id: 23, student_ids: [101], durationMinutes: 15 },
    ],
    slots: maxWindowSlots,
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: {
      maxWindowMinutes: 30,
      windowPreference: 0,
      spreadPreference: 0,
    },
    maxTimeSeconds: 2,
  });
  const maxWindowStarts = maxWindowResult.planEntries
    .map((entry) => maxWindowSlots.find((slot) => slot.id === entry.slot_id).startTime)
    .map((time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)))
    .sort((left, right) => left - right);
  assert.equal(maxWindowStarts.length, 2);
  assert.ok(maxWindowStarts[1] - (maxWindowStarts[0] + 15) <= 30);

  const maxGroupWindowResult = await buildAndSolve({
    zajecia: [
      { id: 34, wykladowca_id: 24, student_group_ids: ['1|STAC|INF|A'], durationMinutes: 15 },
      { id: 35, wykladowca_id: 25, student_group_ids: ['1|STAC|INF|A'], durationMinutes: 15 },
    ],
    slots: maxWindowSlots,
    rooms: [{ id: 1, name: 'Sala 1' }],
    softConstraints: {
      maxWindowMinutes: 30,
      windowPreference: 0,
      spreadPreference: 0,
    },
    maxTimeSeconds: 2,
  });
  const maxGroupWindowStarts = maxGroupWindowResult.planEntries
    .map((entry) => maxWindowSlots.find((slot) => slot.id === entry.slot_id).startTime)
    .map((time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)))
    .sort((left, right) => left - right);
  assert.equal(maxGroupWindowStarts.length, 2);
  assert.ok(maxGroupWindowStarts[1] - (maxGroupWindowStarts[0] + 15) <= 30);

  const unscheduledLessons = await buildAndSolve({
    zajecia: [
      { id: 2, wykladowca_id: 22, grupa_id: 1, typ: 'wykład' },
      { id: 3, wykladowca_id: 23, grupa_id: 1, typ: 'wykład' },
    ],
    slots: [],
    rooms: [{ id: 1, name: 'Sala 1' }],
    maxTimeSeconds: 2,
  });

  assert.equal(unscheduledLessons.planEntries.length, 0);
  assert.equal(
    JSON.parse(unscheduledLessons.report.zawartosc).objectiveValue,
    2
  );
  assert.equal(
    JSON.parse(unscheduledLessons.report.zawartosc).unscheduledLessons,
    2
  );
  assert.equal(
    JSON.parse(unscheduledLessons.report.zawartosc).unscheduledPenalty,
    2
  );
  assert.equal(
    JSON.parse(unscheduledLessons.report.zawartosc).solverObjectiveValue,
    JSON.parse(unscheduledLessons.report.zawartosc).objectiveValue
  );
  console.log('solver objective test passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
