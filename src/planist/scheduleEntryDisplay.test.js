import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeScheduleEntryForDisplay } from './scheduleEntryDisplay.js';

test('normalizes legacy schedule fields used by grouped lesson blocks', () => {
  const entry = normalizeScheduleEntryForDisplay({
    przedmiot: 'Analiza matematyczna',
    typ: 'Ćwiczenia',
    wykladowca: 'Jan Kowalski',
    sala: 'Aula 2',
    grupy: ['G1', 'G2'],
    specialization: 'CTS',
  });

  assert.equal(entry.name, 'Analiza matematyczna');
  assert.equal(entry.fullName, 'Analiza matematyczna');
  assert.equal(entry.type, 'Ćwiczenia');
  assert.equal(entry.lecturer, 'Jan Kowalski');
  assert.equal(entry.room, 'Aula 2');
  assert.deepEqual(entry.group, ['G1', 'G2']);
  assert.equal(entry.specjalnosc, 'CTS');
});

test('preserves canonical fields and supplies a room label when only its id exists', () => {
  const entry = normalizeScheduleEntryForDisplay({
    name: 'Programowanie',
    fullName: 'Podstawy programowania',
    type: 'Laboratorium',
    lecturer: 'Anna Nowak',
    roomId: 12,
    group: ['L1'],
  });

  assert.equal(entry.name, 'Programowanie');
  assert.equal(entry.fullName, 'Podstawy programowania');
  assert.equal(entry.type, 'Laboratorium');
  assert.equal(entry.lecturer, 'Anna Nowak');
  assert.equal(entry.room, 'Sala 12');
  assert.equal(entry.roomId, 12);
  assert.deepEqual(entry.group, ['L1']);
});

test('normalizes alternate room identifiers used by manual-plan payloads', () => {
  const entry = normalizeScheduleEntryForDisplay({
    name: 'Sieci komputerowe',
    type: 'Laboratorium',
    lecturer: 'Marta Wiśniewska',
    sala_id: 7,
    sala_nazwa: 'A-107',
    grupa: 'G2',
  });

  assert.equal(entry.roomId, 7);
  assert.equal(entry.room, 'A-107');
  assert.equal(entry.group, 'G2');
});
