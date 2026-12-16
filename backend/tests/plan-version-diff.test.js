const assert = require('node:assert/strict');
const test = require('node:test');
const {
  comparePlanEntries,
  getVariantEntries,
  getVariantKeys,
} = require('../common/plan-version-diff');

test('porównanie wersji planu wykrywa dodane, usunięte i przeniesione zajęcia', () => {
  const left = [
    {
      planEntryId: 1,
      day: 'Poniedziałek',
      time: '08:00 - 09:30',
      name: 'Programowanie',
      room: 'A-101',
      group: '1',
      type: 'Wykład',
      lecturer: 'Jan Kowalski',
    },
    {
      planEntryId: 2,
      day: 'Wtorek',
      time: '10:00 - 11:30',
      name: 'Matematyka',
      room: 'B-201',
      group: '2',
      type: 'Ćwiczenia',
      lecturer: 'Anna Nowak',
    },
  ];
  const right = [
    { ...left[0] },
    {
      ...left[1],
      day: 'Środa',
      time: '12:00 - 13:30',
      room: 'C-301',
    },
    {
      planEntryId: 3,
      day: 'Czwartek',
      time: '14:00 - 15:30',
      name: 'Bazy danych',
      room: 'A-101',
      group: '1',
      type: 'Laboratorium',
      lecturer: 'Piotr Zieliński',
    },
  ];

  const diff = comparePlanEntries(left, right);
  assert.equal(diff.summary.leftCount, 2);
  assert.equal(diff.summary.rightCount, 3);
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.summary.removed, 0);
  assert.equal(diff.summary.changed, 1);
  assert.equal(diff.summary.moved, 1);
  assert.equal(diff.summary.unchanged, 1);
  assert.equal(diff.added[0].name, 'Bazy danych');
  assert.equal(diff.changed[0].moved, true);
  assert.deepEqual(
    diff.changed[0].changes.map((change) => change.field).sort(),
    ['day', 'room', 'time'].sort()
  );

  const reverseDiff = comparePlanEntries(right, left);
  assert.equal(reverseDiff.summary.added, 0);
  assert.equal(reverseDiff.summary.removed, 1);
  assert.equal(reverseDiff.removed[0].name, 'Bazy danych');
});

test('porównanie wersji obsługuje wpisy bez identyfikatora i puste listy', () => {
  const left = [{ day: 'Poniedziałek', time: '08:00 - 09:30', name: 'Fizyka', group: '1' }];
  const right = [{ day: 'Poniedziałek', time: '08:00 - 09:30', name: 'Fizyka', group: '1' }];
  const diff = comparePlanEntries(left, right);
  assert.equal(diff.summary.unchanged, 1);
  assert.equal(diff.summary.changed, 0);

  const empty = comparePlanEntries(null, undefined);
  assert.equal(empty.summary.leftCount, 0);
  assert.equal(empty.summary.rightCount, 0);
});

test('ekstrakcja wariantów planu z migawki raportu', () => {
  const snapshot = {
    results: {
      '1|Ogólne|STAC': { plan: [{ name: 'A' }] },
      '2|INF|STAC': [{ name: 'B' }],
    },
  };
  assert.deepEqual(getVariantKeys(snapshot), ['1|Ogólne|STAC', '2|INF|STAC']);
  assert.deepEqual(getVariantEntries(snapshot, '1|Ogólne|STAC'), [{ name: 'A' }]);
  assert.deepEqual(getVariantEntries(snapshot, '2|INF|STAC'), [{ name: 'B' }]);
  assert.equal(getVariantEntries(snapshot, '9|X|STAC'), null);
  assert.equal(getVariantEntries(JSON.stringify(snapshot), '1|Ogólne|STAC').length, 1);
  assert.equal(getVariantEntries(null, '1|Ogólne|STAC'), null);
});
