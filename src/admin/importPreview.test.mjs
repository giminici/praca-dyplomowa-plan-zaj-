import assert from 'node:assert/strict'
import test from 'node:test'
import { getSafePreviewFields, validateImportPayload } from './importPreview.mjs'

test('validates import rows against required fields and existing references', () => {
  assert.deepEqual(
    validateImportPayload(
      { przedmiot_id: 99, typ: 'ćwiczenia', czas: '29:00' },
      'class',
      { subjects: [{ id: 1 }] },
    ),
    ['Nie znaleziono przedmiotu o podanym ID', 'Nieprawidłowy format czasu'],
  )
})

test('does not expose passwords in preview fields', () => {
  assert.deepEqual(
    getSafePreviewFields({ login: 'student', haslo: 'secret', nr_albumu: 123 }),
    ['login: student', 'nr_albumu: 123'],
  )
})
