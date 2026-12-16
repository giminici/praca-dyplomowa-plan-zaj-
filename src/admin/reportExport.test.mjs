import assert from 'node:assert/strict'
import test from 'node:test'
import { createCsvContent } from './reportExport.mjs'

test('creates semicolon-separated CSV with escaped quotes and formula protection', () => {
  assert.equal(
    createCsvContent(['Nazwa', 'Uwagi'], [['Przedmiot; 1', '=1+1'], ['"Test"', 'bezpieczne']]),
    '"Nazwa";"Uwagi"\r\n"Przedmiot; 1";"\'=1+1"\r\n"""Test""";"bezpieczne"',
  )
})
