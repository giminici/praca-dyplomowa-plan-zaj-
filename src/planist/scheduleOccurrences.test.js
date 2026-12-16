import test from 'node:test';
import assert from 'node:assert/strict';
import { haveOverlappingScheduleOccurrences } from './scheduleOccurrences.js';

test('same-time biweekly classes on alternating weeks do not overlap', () => {
  assert.equal(haveOverlappingScheduleOccurrences(
    { tydzien_od: 1, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie' },
    { tydzien_od: 2, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie' }
  ), false);
});

test('same-time biweekly classes on the same weeks overlap', () => {
  assert.equal(haveOverlappingScheduleOccurrences(
    { tydzien_od: 1, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie' },
    { tydzien_od: 3, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie' }
  ), true);
});

test('comment-described recurrence and date ranges are respected', () => {
  assert.equal(haveOverlappingScheduleOccurrences(
    { comment: 'co 2 tygodnie', data_rozpoczecia: '2026-10-01', data_zakonczenia: '2026-12-01' },
    { tydzien_od: 2, tydzien_do: 15, cykl_tygodniowy: 'co_2_tygodnie', data_rozpoczecia: '2026-10-01', data_zakonczenia: '2026-12-01' }
  ), false);
  assert.equal(haveOverlappingScheduleOccurrences(
    { data_rozpoczecia: '2026-10-01', data_zakonczenia: '2026-10-10' },
    { data_rozpoczecia: '2026-10-11', data_zakonczenia: '2026-12-01' }
  ), false);
});
