const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeReport, compareReports } = require('../common/scenario-compare');

const entry = (overrides = {}) => ({
  courseId: 1,
  name: 'Matematyka',
  type: 'Wykład',
  group: 'A',
  lecturer: 'Jan Kowalski',
  day: 'Poniedzialek',
  time: '08:00 - 09:30',
  room: 'A101',
  ...overrides,
});

test('summarizeReport liczy zajęcia, niezaplanowane i dni', () => {
  const summary = summarizeReport({
    results: {
      '1|Ogólne|STAC': {
        plan: [entry(), entry({ courseId: 2, day: 'Wtorek' })],
        unscheduled: [{ id: 3, name: 'Niezaplanowane' }],
      },
    },
  });
  assert.equal(summary.variantCount, 1);
  assert.equal(summary.scheduledCount, 2);
  assert.equal(summary.unscheduledCount, 1);
  assert.equal(summary.hasConflicts, true);
  assert.equal(summary.dayUsage[0].day, 'Poniedzialek');
});

test('compareReports wykrywa dodane, usunięte, przeniesione i zmianę sali', () => {
  const base = {
    results: {
      '1|Ogólne|STAC': {
        plan: [
          entry({ courseId: 1 }),
          entry({ courseId: 2, name: 'Fizyka' }),
          entry({ courseId: 3, name: 'Chemia' }),
        ],
      },
    },
  };
  const target = {
    results: {
      '1|Ogólne|STAC': {
        plan: [
          entry({ courseId: 1 }),
          entry({ courseId: 2, name: 'Fizyka', day: 'Wtorek' }),
          entry({ courseId: 3, name: 'Chemia', room: 'B202' }),
          entry({ courseId: 4, name: 'Biologia' }),
        ],
      },
    },
  };

  const diff = compareReports(base, target);
  assert.equal(diff.totals.added, 1);
  assert.equal(diff.totals.removed, 0);
  assert.equal(diff.totals.moved, 1);
  assert.equal(diff.totals.roomChanged, 1);
  assert.equal(diff.totals.unchanged, 1);
  assert.equal(diff.variants['1|Ogólne|STAC'].added[0].name, 'Biologia');
});

test('compareReports obsługuje raporty jako tekst JSON i pusty raport', () => {
  const diff = compareReports(JSON.stringify({ results: {} }), 'nie-json');
  assert.equal(diff.totals.changes, 0);
  assert.equal(diff.baseSummary.scheduledCount, 0);
});
