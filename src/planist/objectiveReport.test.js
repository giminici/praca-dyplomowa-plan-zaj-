import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateObjectiveReports,
  describeObjectiveBreakdownDetail,
  getObjectiveSummary,
  reconcileOptimizationReport,
} from './objectiveReport.js';

test('reconciles an optimization report with the selected variant unscheduled count', () => {
  const report = reconcileOptimizationReport({
    objectiveValue: 20955689,
    unscheduledLessons: 3,
    unscheduledPenalty: 12599337,
    unscheduledPenaltyPerLesson: 4199779,
    objectiveBreakdown: {
      lecturerPreferencePenalty: 0,
      preferredStartPenalty: 0,
      preferredDayPenalty: 0,
      lateHourPenalty: 6794,
      groupingBonus: 0,
      adjacencyBonus: -50000,
      unscheduledPenalty: 20998895,
      total: 20955689,
    },
  }, 3);

  assert.equal(report.unscheduledLessons, 3);
  assert.equal(report.unscheduledPenalty, 12599337);
  assert.equal(report.objectiveBreakdown.unscheduledPenalty, 12599337);
  assert.equal(report.objectiveValue, 12556131);
  assert.equal(report.objectiveBreakdown.total, report.objectiveValue);
  assert.equal(report.objectiveValueSource, 'selection-report-reconciled-to-visible-unscheduled');
});

test('preserves a report whose objective breakdown already matches its selected variant', () => {
  const source = {
    objectiveValue: 12556131,
    unscheduledLessons: 3,
    unscheduledPenalty: 12599337,
    unscheduledPenaltyPerLesson: 4199779,
    objectiveBreakdown: {
      lateHourPenalty: 6794,
      adjacencyBonus: -50000,
      unscheduledPenalty: 12599337,
      total: 12556131,
    },
  };

  assert.deepEqual(reconcileOptimizationReport(source, 3), source);
});

test('preserves the raw solver value separately when reconciling a selected variant', () => {
  const report = reconcileOptimizationReport({
    objectiveValue: 120,
    solverObjectiveValue: 200,
    solverObjectiveSource: 'cp-sat',
    unscheduledLessons: 2,
    unscheduledPenalty: 100,
    unscheduledPenaltyPerLesson: 50,
    objectiveBreakdown: {
      lecturerPreferencePenalty: 0,
      preferredStartPenalty: 0,
      preferredDayPenalty: 0,
      lateHourPenalty: 20,
      groupingBonus: 0,
      adjacencyBonus: 0,
      unscheduledPenalty: 100,
      total: 120,
    },
    objectiveValueSource: 'selection-plan-evaluation-including-unscheduled-penalty',
  }, 1);

  assert.equal(report.solverObjectiveValue, 200);
  assert.equal(report.objectiveValue, 70);
  assert.equal(report.objectiveBreakdown.total, report.objectiveValue);
});

test('uses only the raw solver objective and never substitutes the variant score', () => {
  assert.deepEqual(getObjectiveSummary({
    solverObjectiveValue: 400,
    objectiveValue: 70,
    objectiveValueSource: 'selection-plan-evaluation-including-unscheduled-penalty',
  }), {
    value: 400,
    label: 'Wynik funkcji celu CP-SAT (niżej = lepiej)',
  });
  assert.equal(getObjectiveSummary({
    objectiveValue: 70,
    objectiveValueSource: 'selection-plan-evaluation-including-unscheduled-penalty',
  }), null);
  assert.equal(getObjectiveSummary({
    objectiveValue: 70,
  }), null);
  assert.equal(getObjectiveSummary({ objectiveValue: null }), null);
});

test('aggregates joint objective reports once per selected semester and mode', () => {
  const semesterFive = {
    objectiveValue: 100,
    solverObjectiveValue: 900,
    objectiveValueSource: 'joint-selection-plan-evaluation-including-unscheduled-penalty',
    objectiveScopeKey: '5|STAC',
    objectiveBreakdown: { preferredStartPenalty: 100, unscheduledPenalty: 0, total: 100 },
    objectiveBreakdownDetails: {
      preferredStartPenalty: { eligibleCount: 3, appliedCount: 2, unit: 'zajęć' },
    },
  };
  const semesterSix = {
    ...semesterFive,
    objectiveValue: 50,
    objectiveScopeKey: '6|STAC',
    objectiveBreakdown: { preferredStartPenalty: 50, unscheduledPenalty: 0, total: 50 },
    objectiveBreakdownDetails: {
      preferredStartPenalty: { eligibleCount: 2, appliedCount: 1, unit: 'zajęć' },
    },
  };

  const report = aggregateObjectiveReports([
    { combinedOptimization: semesterFive },
    { combinedOptimization: semesterFive },
    { combinedOptimization: semesterSix },
  ]);

  assert.equal(report.objectiveValue, 150);
  assert.equal(report.objectiveBreakdown.preferredStartPenalty, 150);
  assert.equal(report.objectiveBreakdownDetails.preferredStartPenalty.eligibleCount, 5);
  assert.equal(report.objectiveScopeKey, '5|STAC,6|STAC');
  assert.deepEqual(getObjectiveSummary(semesterFive), {
    value: 100,
    label: 'Łączna wartość funkcji celu dla wybranych opcji (niżej = lepiej)',
  });
});

test('aggregates objective breakdowns from all three selected variants when joint data is absent', () => {
  const reports = [120, 230, 350].map((total, index) => ({
    objectiveValue: total,
    solverObjectiveValue: total,
    unscheduledLessons: index,
    objectiveBreakdown: {
      preferredStartPenalty: total - (index * 10),
      unscheduledPenalty: index * 10,
      total,
    },
    objectiveBreakdownDetails: {
      preferredStartPenalty: {
        eligibleCount: index + 1,
        appliedCount: 1,
        unit: 'zajęć',
      },
    },
  }));
  const report = aggregateObjectiveReports(reports);

  assert.equal(report.objectiveValue, 700);
  assert.equal(report.objectiveBreakdown.preferredStartPenalty, 670);
  assert.equal(report.objectiveBreakdown.unscheduledPenalty, 30);
  assert.equal(report.objectiveBreakdownDetails.preferredStartPenalty.eligibleCount, 6);
  assert.equal(
    getObjectiveSummary(report).label,
    'Łączna wartość funkcji celu dla wybranych opcji (niżej = lepiej)'
  );
  assert.equal(getObjectiveSummary(report).value, 700);
});

test('explains zero objective values with evaluated and applied counts', () => {
  assert.equal(
    describeObjectiveBreakdownDetail('lateHourPenalty', {
      eligibleCount: 26,
      appliedCount: 0,
      unit: 'zajęć',
    }),
    '0/26 zajęć z naliczoną karą'
  );
  assert.equal(
    describeObjectiveBreakdownDetail('lecturerPreferencePenalty', {
      eligibleCount: 0,
      appliedCount: 0,
      unit: 'zajęć',
    }),
    'brak aktywnych warunków'
  );
});
