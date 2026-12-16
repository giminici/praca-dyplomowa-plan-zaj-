const assert = require('assert');
const { canPlace, scorePlacement } = require('../common/scheduler');

const existingClass = {
  courseId: 1,
  lecturerId: 7,
  day: 'Poniedzialek',
  start: 480,
  duration: 60,
  semestr: '1',
  tryb: 'STAC',
  specjalnosc: 'INF',
  group: ['A'],
  students: new Set(),
};

const distantClass = {
  ...existingClass,
  courseId: 2,
  start: 660,
};

assert.equal(
  canPlace({ ...distantClass, lecturerId: 8 }, [existingClass], {}, { maxWindowMinutes: 60 }),
  false,
  'Limit okienka powinien obejmować zajęcia tej samej grupy prowadzone przez różne osoby'
);

const nearbyClass = { ...distantClass, start: 555 };
assert.equal(
  canPlace(nearbyClass, [existingClass], {}, { maxWindowMinutes: 60 }),
  true,
  'Heurystyka powinna dopuszczać okienko krótsze od limitu'
);

assert.equal(
  canPlace({ ...distantClass, group: ['B'] }, [existingClass], {}, { maxWindowMinutes: 60 }),
  true,
  'Limit okienka nie powinien łączyć różnych grup'
);

assert.equal(
  canPlace({ ...distantClass, semestr: '2' }, [existingClass], {}, { maxWindowMinutes: 60 }),
  true,
  'Limit okienka nie powinien łączyć grup o tej samej nazwie z różnych semestrów'
);

const sameStudentDifferentGroup = {
  ...distantClass,
  lecturerId: 8,
  group: ['B'],
  students: new Set([42]),
};
const enrolledClass = { ...existingClass, group: ['A'], students: new Set([42]) };
assert.equal(
  canPlace(sameStudentDifferentGroup, [enrolledClass], {}, { maxWindowMinutes: 60 }),
  false,
  'Limit okienka powinien obejmować wspólnych studentów mimo różnych grup i prowadzących'
);

const morningClass = { day: 'Poniedzialek', start: 600, duration: 60 };
const afternoonClass = { day: 'Poniedzialek', start: 1020, duration: 60 };
const preferences = { preferredTimeRange: { start: 16 * 60, end: 21 * 60 } };
assert.ok(
  scorePlacement(afternoonClass, [], preferences, {}, {}, {}) >
    scorePlacement(morningClass, [], preferences, {}, {}, {}),
  'Heurystyka powinna preferować wybraną porę dnia'
);

console.log('generation preferences test passed');
