export const reconcileOptimizationReport = (optimization, unscheduledLessons) => {
  if (!optimization || !Number.isInteger(unscheduledLessons) || unscheduledLessons < 0) {
    return optimization;
  }

  const toFiniteNumber = (value) => (
    value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
      ? Number(value)
      : null
  );
  const breakdown = optimization.objectiveBreakdown;
  const reportedLessons = toFiniteNumber(optimization.unscheduledLessons);
  const breakdownPenalty = toFiniteNumber(breakdown?.unscheduledPenalty);
  const reportedPenalty = toFiniteNumber(optimization.unscheduledPenalty) ?? breakdownPenalty;
  const reportedUnitPenalty = toFiniteNumber(optimization.unscheduledPenaltyPerLesson);
  const unitPenalty = reportedUnitPenalty !== null && reportedUnitPenalty >= 0
    ? reportedUnitPenalty
    : Number.isInteger(reportedLessons) && reportedLessons > 0 && reportedPenalty !== null
      ? reportedPenalty / reportedLessons
      : reportedPenalty === 0
        ? 0
        : null;

  if (!Number.isFinite(unitPenalty)) return optimization;

  const unscheduledPenalty = unscheduledLessons * unitPenalty;
  let objectiveBreakdown = breakdown;
  let objectiveValue = toFiniteNumber(optimization.objectiveValue);

  if (breakdown) {
    objectiveBreakdown = {
      ...breakdown,
      unscheduledPenalty,
    };
    const components = Object.entries(objectiveBreakdown)
      .filter(([key]) => key !== 'total')
      .map(([, value]) => toFiniteNumber(value));
    if (components.length > 0 && components.every((value) => value !== null)) {
      objectiveValue = components.reduce((total, value) => total + value, 0);
      objectiveBreakdown.total = objectiveValue;
    }
  } else if (objectiveValue !== null && reportedPenalty !== null) {
    objectiveValue += unscheduledPenalty - reportedPenalty;
  }

  const changed = reportedLessons !== unscheduledLessons
    || reportedPenalty === null
    || reportedPenalty !== unscheduledPenalty
    || (breakdown && toFiniteNumber(breakdown.total) !== objectiveValue)
    || toFiniteNumber(optimization.objectiveValue) !== objectiveValue;

  const reconciledOptimization = {
    ...optimization,
    ...(objectiveValue !== null ? { objectiveValue } : {}),
    objectiveBreakdown,
    unscheduledLessons,
    unscheduledPenalty,
  };
  if (changed) {
    reconciledOptimization.objectiveValueSource = 'selection-report-reconciled-to-visible-unscheduled';
    reconciledOptimization.objectiveBreakdownSource = 'selection-report-reconciled-to-visible-unscheduled';
  }
  return reconciledOptimization;
};

export const getObjectiveSummary = (optimization) => {
  if (!optimization) return null;

  const toFiniteNumber = (value) => (
    value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
      ? Number(value)
      : null
  );
  const aggregatedValue = [
    'joint-selection-plan-evaluation-including-unscheduled-penalty',
    'selected-variant-objective-aggregation-including-unscheduled-penalty',
  ].includes(optimization.objectiveValueSource)
    ? toFiniteNumber(optimization.objectiveValue)
    : null;
  if (aggregatedValue !== null) {
    return {
      value: aggregatedValue,
      label: 'Łączna wartość funkcji celu dla wybranych opcji (niżej = lepiej)',
    };
  }

  const solverValue = toFiniteNumber(optimization.solverObjectiveValue);
  if (solverValue !== null) {
    return {
      value: solverValue,
      label: 'Wynik funkcji celu CP-SAT (niżej = lepiej)',
    };
  }

  return null;
};

export const aggregateObjectiveReports = (optimizations = []) => {
  const reports = optimizations
    .filter(Boolean)
    .map((optimization) => optimization.combinedOptimization || optimization);
  const jointReports = reports.filter((optimization) => (
    optimization.objectiveValueSource
      === 'joint-selection-plan-evaluation-including-unscheduled-penalty'
      && optimization.objectiveBreakdown
      && Number.isFinite(Number(optimization.objectiveBreakdown.total))
  ));
  const uniqueReports = new Map();
  jointReports.forEach((optimization, index) => {
    const key = optimization.objectiveScopeKey || `report-${index}`;
    if (!uniqueReports.has(key)) uniqueReports.set(key, optimization);
  });

  if (uniqueReports.size === 0) {
    const reportsWithBreakdown = reports.filter((optimization) => (
      optimization.objectiveBreakdown
      && Number.isFinite(Number(optimization.objectiveBreakdown.total))
    ));
    if (reportsWithBreakdown.length === 0) {
      return reports.find((optimization) => optimization.objectiveValue != null) || null;
    }
    if (reportsWithBreakdown.length === 1) return reportsWithBreakdown[0];

    const breakdownKeys = Object.keys(reportsWithBreakdown[0].objectiveBreakdown);
    const objectiveBreakdown = Object.fromEntries(
      breakdownKeys.map((key) => [
        key,
        reportsWithBreakdown.reduce(
          (total, optimization) => total + (Number(optimization.objectiveBreakdown[key]) || 0),
          0
        ),
      ])
    );
    const detailKeys = Object.keys(reportsWithBreakdown[0].objectiveBreakdownDetails || {});
    const objectiveBreakdownDetails = Object.fromEntries(
      detailKeys.map((key) => [key, reportsWithBreakdown.reduce((total, optimization) => ({
        eligibleCount: total.eligibleCount
          + (Number(optimization.objectiveBreakdownDetails?.[key]?.eligibleCount) || 0),
        appliedCount: total.appliedCount
          + (Number(optimization.objectiveBreakdownDetails?.[key]?.appliedCount) || 0),
        unit: optimization.objectiveBreakdownDetails?.[key]?.unit || total.unit || 'zajęć',
      }), { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' })])
    );

    return {
      ...reportsWithBreakdown[0],
      objectiveValue: objectiveBreakdown.total,
      objectiveBreakdown,
      objectiveBreakdownDetails,
      objectiveValueSource: 'selected-variant-objective-aggregation-including-unscheduled-penalty',
      unscheduledLessons: reportsWithBreakdown.reduce(
        (total, optimization) => total + (Number(optimization.unscheduledLessons) || 0),
        0
      ),
      unscheduledPenalty: objectiveBreakdown.unscheduledPenalty,
    };
  }
  const uniqueJointReports = [...uniqueReports.values()];
  if (uniqueJointReports.length === 1) return uniqueJointReports[0];

  const breakdownKeys = Object.keys(uniqueJointReports[0].objectiveBreakdown);
  const objectiveBreakdown = Object.fromEntries(
    breakdownKeys.map((key) => [
      key,
      uniqueJointReports.reduce(
        (total, optimization) => total + (Number(optimization.objectiveBreakdown[key]) || 0),
        0
      ),
    ])
  );
  const detailKeys = Object.keys(uniqueJointReports[0].objectiveBreakdownDetails || {});
  const objectiveBreakdownDetails = Object.fromEntries(
    detailKeys.map((key) => [key, uniqueJointReports.reduce((total, optimization) => ({
      eligibleCount: total.eligibleCount
        + (Number(optimization.objectiveBreakdownDetails?.[key]?.eligibleCount) || 0),
      appliedCount: total.appliedCount
        + (Number(optimization.objectiveBreakdownDetails?.[key]?.appliedCount) || 0),
      unit: optimization.objectiveBreakdownDetails?.[key]?.unit || total.unit || 'zajęć',
    }), { eligibleCount: 0, appliedCount: 0, unit: 'zajęć' })])
  );

  return {
    ...uniqueJointReports[0],
    objectiveValue: objectiveBreakdown.total,
    objectiveBreakdown,
    objectiveBreakdownDetails,
    objectiveScopeKey: [...uniqueReports.keys()].join(','),
    unscheduledLessons: uniqueJointReports.reduce(
      (total, optimization) => total + (Number(optimization.unscheduledLessons) || 0),
      0
    ),
    unscheduledPenalty: objectiveBreakdown.unscheduledPenalty,
  };
};

export const describeObjectiveBreakdownDetail = (key, detail) => {
  if (!detail || !Number.isInteger(detail.eligibleCount) || !Number.isInteger(detail.appliedCount)) {
    return 'Brak danych o zastosowaniu kryterium';
  }
  if (detail.eligibleCount === 0) return 'brak aktywnych warunków';
  if (key === 'unscheduledPenalty') {
    return `${detail.appliedCount}/${detail.eligibleCount} niezaplanowanych zajęć`;
  }
  if (key === 'groupingBonus' || key === 'adjacencyBonus') {
    return `${detail.appliedCount}/${detail.eligibleCount} ${detail.unit} z premią`;
  }
  return `${detail.appliedCount}/${detail.eligibleCount} ${detail.unit} z naliczoną karą`;
};
