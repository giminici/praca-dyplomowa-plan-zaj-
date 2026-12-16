import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateManualPlanHours } from './manualPlanHours.js';

test('manual plan hours calculate the requirement from the semester class schedule', () => {
  const result = calculateManualPlanHours({
    semester: '1|Ogólne|STAC',
    courses: [{
      courseId: 1,
      name: 'Wykład',
      type: 'Wykład',
      duration: 60,
      data_rozpoczecia: '2026-10-05',
      data_zakonczenia: '2026-10-05',
    }],
    entries: [{
      courseId: 1,
      type: 'Wykład',
      day: 'Poniedziałek',
      time: '08:00 - 09:00',
      data_rozpoczecia: '2026-10-05',
      data_zakonczenia: '2026-10-05',
    }],
  });

  assert.equal(result.subjects[0].lectureHours, 1.33);
  assert.equal(result.subjects[0].requiredHours, 1.33);
  assert.equal(result.subjects[0].actualScheduledHours, 1.33);
  assert.equal(result.requiredHours, 1.33);
  assert.equal(result.scheduledHours, 1.33);
  assert.equal(result.fulfilledPercent, 100);
});

test('manual plan hours respect week patterns, holidays, and the February 3 winter cutoff', () => {
  const result = calculateManualPlanHours({
    semester: '1',
    courses: [{ courseId: 1, type: 'Ćwiczenia', duration: 90, groups: ['1'] }],
    entries: [{
      courseId: 1,
      type: 'Ćwiczenia',
      day: 'Środa',
      time: '08:00 - 09:30',
      tydzien_od: 1,
      tydzien_do: 18,
    }],
  });

  assert.equal(result.courses[0].scheduledHours, result.courses[0].requiredHours);
  assert.equal(result.fulfilledPercent, 100);
});

test('manual plan hours respect configured date boundaries and leave summer semesters unsupported', () => {
  const winter = calculateManualPlanHours({
    semester: '3',
    courses: [{
      courseId: 1,
      type: 'Wykład',
      duration: 60,
      data_rozpoczecia: '2026-10-12',
      data_zakonczenia: '2026-10-19',
    }],
    entries: [{
      courseId: 1,
      type: 'Wykład',
      day: 'Poniedziałek',
      time: '08:00 - 09:00',
      data_rozpoczecia: '2026-10-12',
      data_zakonczenia: '2026-10-19',
    }],
  });
  assert.equal(winter.courses[0].scheduledHours, 2.67);
  assert.equal(calculateManualPlanHours({ semester: '2' }), null);
});

test('manual plan hours include courses missing required-hour data and accept alternate time fields', () => {
  const result = calculateManualPlanHours({
    semester: '1',
    courses: [
      { courseId: 1, name: 'Dane godzinowe', duration: 60 },
      { courseId: 2, name: 'Brak wymiaru', duration: 90 },
    ],
    entries: [
      { courseId: 1, day: 'Poniedziałek', startTime: '08:00', endTime: '09:00' },
      { courseId: 2, day: 'Wtorek', duration: 90, type: 'Ćwiczenia' },
    ],
  });

  assert.equal(result.courses.length, 2);
  assert.equal(result.courses[0].scheduledHours, 20);
  assert.equal(result.courses[1].requiredHours, 30);
  assert.equal(result.courses[1].scheduledHours, 30);
  assert.equal(result.missingRequirementCount, 0);
  assert.equal(result.fulfilledPercent, 100);
});

test('45, 60, and 90 minute classes count as 1, 1.33, and 2 teaching hours', () => {
  const durations = [45, 60, 90];
  const courses = durations.map((duration, index) => ({
    courseId: index + 1,
    type: 'Wykład',
    duration,
    data_rozpoczecia: '2026-10-05',
    data_zakonczenia: '2026-10-05',
    requiredHours: 10,
  }));
  const entries = durations.map((duration, index) => ({
    courseId: index + 1,
    day: 'Poniedziałek',
    time: `08:00 - ${duration === 45 ? '08:45' : duration === 60 ? '09:00' : '09:30'}`,
    data_rozpoczecia: '2026-10-05',
    data_zakonczenia: '2026-10-05',
  }));

  const result = calculateManualPlanHours({ semester: '1', courses, entries });
  assert.deepEqual(result.courses.map((course) => course.scheduledHours), [1, 1.33, 2]);
});

test('generated semester-specific course ids match catalog entries by source id', () => {
  const result = calculateManualPlanHours({
    semester: '3',
    courses: [{
      courseId: 123,
      subjectId: 45,
      name: 'Przedmiot',
      type: 'Wykład',
      duration: 60,
    }],
    entries: [{
      courseId: '123-3',
      sourceId: 123,
      type: 'Wykład',
      day: 'Poniedziałek',
      time: '08:00 - 09:00',
    }],
  });

  assert.equal(result.courses[0].plannedHours, 20);
  assert.equal(result.subjects[0].actualScheduledHours, 20);
});

test('weekly class requirements use 15 semester meetings at 45-minute teaching-hour units', () => {
  const durations = [45, 90, 135];
  const courses = durations.map((duration, index) => ({
    courseId: index + 1,
    subjectId: 30,
    name: 'Przedmiot',
    type: index === 0 ? 'Wykład' : 'Laboratorium',
    duration,
    groups: index === 0 ? [] : ['G1'],
  }));

  const result = calculateManualPlanHours({ semester: '1', courses });

  assert.deepEqual(
    result.courses.map((course) => course.requiredHours),
    [15, 30, 45],
  );
  assert.equal(result.subjects[0].lectureHours, 15);
  assert.equal(result.subjects[0].otherHours, 75);
  assert.equal(result.subjects[0].requiredHours, 90);
});

test('practical class requirements multiply by the number of assigned groups', () => {
  const result = calculateManualPlanHours({
    semester: '1',
    courses: [{
      courseId: 10,
      subjectId: 31,
      name: 'Laboratorium',
      type: 'Laboratorium',
      duration: 90,
      groups: ['G1', 'G2'],
    }],
  });

  assert.equal(result.courses[0].requiredHours, 60);
  assert.equal(result.subjects[0].otherHours, 60);
});

test('subject hours split lectures from other classes without duplicating the subject requirement', () => {
  const result = calculateManualPlanHours({
    semester: '1',
    courses: [
      {
        courseId: 101,
        subjectId: 20,
        name: 'Algorytmy',
        type: 'Wykład',
        duration: 45,
        data_rozpoczecia: '2026-10-05',
        data_zakonczenia: '2026-10-05',
      },
      {
        courseId: 102,
        subjectId: 20,
        name: 'Algorytmy',
        type: 'Laboratorium',
        duration: 90,
        groups: ['G1', 'G2'],
        data_rozpoczecia: '2026-10-06',
        data_zakonczenia: '2026-10-06',
      },
    ],
    entries: [
      {
        courseId: 101,
        day: 'Poniedziałek',
        time: '08:00 - 08:45',
        data_rozpoczecia: '2026-10-05',
        data_zakonczenia: '2026-10-05',
      },
      {
        courseId: 102,
        group: ['G1', 'G2'],
        day: 'Wtorek',
        time: '08:00 - 09:30',
        data_rozpoczecia: '2026-10-06',
        data_zakonczenia: '2026-10-06',
      },
    ],
  });

  assert.equal(result.subjects.length, 1);
  assert.deepEqual(
    {
      lectureHours: result.subjects[0].lectureHours,
      otherHours: result.subjects[0].otherHours,
      requiredHours: result.subjects[0].requiredHours,
      actualScheduledHours: result.subjects[0].actualScheduledHours,
    },
    { lectureHours: 1, otherHours: 4, requiredHours: 5, actualScheduledHours: 5 },
  );
  assert.equal(result.requiredHours, 5);
});
