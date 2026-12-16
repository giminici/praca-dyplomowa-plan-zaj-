const optimizationStatusLabels = {
  OPTIMAL: 'Optymalny',
  FEASIBLE: 'Wykonalny',
  FALLBACK: 'Wykonalny',
  INFEASIBLE: 'Niedopuszczalny',
};

export const getOptimizationStatusLabel = (status) => (
  optimizationStatusLabels[String(status || '').toUpperCase()] || null
);
