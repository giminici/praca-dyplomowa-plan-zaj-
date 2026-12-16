const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getApprovedSelectionKeys,
  getBlockedSelectionKeys,
  getCurrentPlanSelections,
} = require('../common/current-plan-selections');

const reportRow = (id, date, results, manual = false, extraMetadata = {}) => ({
  id_plan: id,
  data_utworzenia: date,
  zawartosc: {
    results,
    metadata: { manual, ...extraMetadata },
  },
});

test('current plan selections include the latest manual variant per specialization and suppress older generated data', () => {
  const selections = getCurrentPlanSelections([
    reportRow(8, '2026-10-08', { '5|STAC|CTS+IOSI+ISP': { plan: [] }, '6|STAC|Ogólne': { plan: [] } }),
    reportRow(10, '2026-10-10', { '5|CTS|STAC': { plan: [] } }, true),
    reportRow(9, '2026-10-09', { '5|STAC|ISP': { plan: [] } }, true),
    reportRow(7, '2026-10-07', { '5|STAC|CTS': { plan: [] } }, true),
  ]);

  assert.deepEqual(
    selections.map(({ planId, planKey }) => `${planId}|${planKey}`).sort(),
    ['10|5|CTS|STAC', '9|5|STAC|ISP', '8|6|STAC|Ogólne'].sort(),
  );
});

test('current plan selections preserve all variants from the latest generated report', () => {
  const selections = getCurrentPlanSelections([
    reportRow(12, '2026-10-12', {
      '5|STAC|CTS': { plan: [] },
      '5|STAC|ISP': { plan: [] },
    }),
    reportRow(11, '2026-10-11', { '5|STAC|CTS': { plan: [] } }),
  ]);

  assert.deepEqual(
    selections.map(({ planId, planKey }) => `${planId}|${planKey}`).sort(),
    ['12|5|STAC|CTS', '12|5|STAC|ISP'].sort(),
  );
});

test('manual plan for one specialization does not hide a generated plan for another', () => {
  const selections = getCurrentPlanSelections([
    reportRow(16, '2026-10-16', { '1|INF|STAC': { plan: [] } }, true),
    reportRow(15, '2026-10-15', { '1|IDSI|STAC': { plan: [] } }),
    reportRow(14, '2026-10-14', {
      '1|INF|STAC': { plan: [] },
      '1|IDSI|STAC': { plan: [] },
    }),
  ], '1');

  assert.deepEqual(
    selections.map(({ planId, planKey, semester, studyMode }) => `${planId}|${planKey}|${semester}|${studyMode}`).sort(),
    ['15|1|IDSI|STAC|1|STAC', '16|1|INF|STAC|1|STAC'].sort(),
  );
});

test('current plan selections can be restricted to a semester', () => {
  const selections = getCurrentPlanSelections([
    reportRow(14, '2026-10-14', { '5|STAC|CTS': { plan: [] }, '6|NSTAC|ISP': { plan: [] } }),
  ], '6');

  assert.deepEqual(selections.map(({ planKey }) => planKey), ['6|NSTAC|ISP']);
});

test('current plan selections can be restricted to a Roman-numeral semester key', () => {
  const selections = getCurrentPlanSelections([
    reportRow(15, '2026-10-15', { 'V|STAC|CTS': { plan: [] } }),
  ], '5');

  assert.deepEqual(selections.map(({ planKey }) => planKey), ['V|STAC|CTS']);
});

test('published plan variants override newer automatically selected versions', () => {
  const selections = getCurrentPlanSelections([
    reportRow(21, '2026-10-21', {
      '5|CTS|STAC': { plan: [] },
      '5|ISP|STAC': { plan: [] },
    }),
    reportRow(20, '2026-10-20', { '5|CTS|STAC': { plan: [] } }, false, {
      publishedSelections: [{
        planId: 20,
        planKey: '5|CTS|STAC',
        semester: '5',
        studyMode: 'STAC',
        specialization: 'CTS',
      }],
    }),
  ]);

  assert.deepEqual(
    selections.map(({ planId, planKey }) => `${planId}|${planKey}`).sort(),
    ['20|5|CTS|STAC', '21|5|ISP|STAC'].sort(),
  );
});

test('approved selection keys are read from director decisions on plan rows', () => {
  const approved = getApprovedSelectionKeys([
    {
      id_plan: 30,
      reviews: [
        { planKey: '5|STAC|CTS', status: 'approved' },
        { planKey: '6|STAC|ISP', status: 'revision_requested' },
      ],
    },
    {
      id_plan: 31,
      reviews: JSON.stringify([{ planKey: '5|STAC|CTS', status: 'approved' }]),
    },
    {
      id_plan: 32,
      reviews: [{ planKey: '5|STAC|CTS', status: 'pending_review' }],
    },
  ]);

  assert.deepEqual(
    [...approved].sort(),
    ['30|5|STAC|CTS', '31|5|STAC|CTS'].sort(),
  );
});

test('public selections hide plans that were not approved by the director', () => {
  const rows = [
    reportRow(41, '2026-10-21', { '5|STAC|CTS': { plan: [] } }, true),
    reportRow(40, '2026-10-20', { '5|STAC|CTS': { plan: [] } }, true),
  ];
  rows[1].reviews = [{ planKey: '5|STAC|CTS', status: 'approved' }];

  const selections = getCurrentPlanSelections(rows, 'all', {
    approvedSelections: getApprovedSelectionKeys(rows),
  });

  assert.deepEqual(
    selections.map(({ planId, planKey }) => `${planId}|${planKey}`),
    ['40|5|STAC|CTS'],
  );
});

test('public selections return nothing when no variant was approved or published', () => {
  const rows = [
    reportRow(50, '2026-10-21', { '5|STAC|CTS': { plan: [] } }, true),
  ];
  rows[0].reviews = [{ planKey: '5|STAC|CTS', status: 'pending_review' }];

  const selections = getCurrentPlanSelections(rows, 'all', {
    approvedSelections: getApprovedSelectionKeys(rows),
  });

  assert.deepEqual(selections, []);
});

test('explicitly published variants stay visible without a director decision', () => {
  const rows = [
    reportRow(60, '2026-10-20', { '5|STAC|CTS': { plan: [] } }, false, {
      publishedSelections: [{
        planId: 60,
        planKey: '5|STAC|CTS',
        semester: '5',
        studyMode: 'STAC',
        specialization: 'CTS',
      }],
    }),
  ];

  const selections = getCurrentPlanSelections(rows, 'all', {
    approvedSelections: getApprovedSelectionKeys(rows),
  });

  assert.deepEqual(
    selections.map(({ planId, planKey }) => `${planId}|${planKey}`),
    ['60|5|STAC|CTS'],
  );
});

test('published variant is hidden again when it is sent back to review', () => {
  const rows = [
    reportRow(70, '2026-10-20', { '5|STAC|CTS': { plan: [] } }, false, {
      publishedSelections: [{
        planId: 70,
        planKey: '5|STAC|CTS',
        semester: '5',
        studyMode: 'STAC',
        specialization: 'CTS',
      }],
    }),
  ];
  rows[0].reviews = [{ planKey: '5|STAC|CTS', status: 'pending_review' }];

  const selections = getCurrentPlanSelections(rows, 'all', {
    approvedSelections: getApprovedSelectionKeys(rows),
    blockedSelections: getBlockedSelectionKeys(rows),
  });

  assert.deepEqual(selections, []);
});
