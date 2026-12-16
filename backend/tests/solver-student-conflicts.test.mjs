import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAndSolve } from '../routes/src/solver.js';

test('classes attended by the same student cannot overlap', async () => {
  const result = await buildAndSolve({
    zajecia: [
      { id: 1, wykladowca_id: 11, grupa_id: 101, student_ids: [7001], durationMinutes: 60 },
      { id: 2, wykladowca_id: 12, grupa_id: 102, student_ids: [7001], durationMinutes: 60 },
    ],
    slots: [{ id: 1, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '09:00' }],
    rooms: [{ id: 1, name: 'Sala 1' }, { id: 2, name: 'Sala 2' }],
    maxTimeSeconds: 2,
  });

  assert.equal(result.planEntries.length, 1);
});

test('classes attended by the same student may overlap in separate weeks', async () => {
  const result = await buildAndSolve({
    zajecia: [
      {
        id: 11,
        wykladowca_id: 21,
        grupa_id: 201,
        student_ids: [7001],
        durationMinutes: 60,
        tydzien_od: 1,
        tydzien_do: 5,
      },
      {
        id: 12,
        wykladowca_id: 22,
        grupa_id: 202,
        student_ids: [7001],
        durationMinutes: 60,
        tydzien_od: 6,
        tydzien_do: 10,
      },
    ],
    slots: [{ id: 11, dayOfWeek: 'Poniedzialek', startTime: '08:00', endTime: '09:00' }],
    rooms: [{ id: 11, name: 'Sala 1' }, { id: 12, name: 'Sala 2' }],
    maxTimeSeconds: 2,
  });

  assert.equal(result.planEntries.length, 2);
});
