const assert = require('node:assert/strict');
const test = require('node:test');
const pool = require('../db');
const router = require('../routes/plan');

const getHandler = (path) => {
  const route = router.stack.find((layer) => layer.route?.path === path);
  return route?.route.stack[0].handle;
};

const listHandler = getHandler('/list');
const lastHandler = getHandler('/last');
const lecturerHandler = getHandler('/lecturer/:lecturerId');

const planRow = (id, date, results, { reviews = [], metadata = {} } = {}) => ({
  id_plan: id,
  data_utworzenia: date,
  selected_semesters: [],
  study_mode: 'STAC',
  opis: null,
  zawartosc: { results, metadata },
  reviews,
});

const createResponse = () => {
  let statusCode = 200;
  let body;
  return {
    get statusCode() { return statusCode; },
    get body() { return body; },
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; },
  };
};

test('public plan list shows only approved variants', async () => {
  const originalQuery = pool.query;
  const rows = [
    planRow(71, '2026-10-21T00:00:00Z', { '5|STAC|CTS': { plan: [] } }, {
      reviews: [{ planKey: '5|STAC|CTS', status: 'pending_review' }],
    }),
    planRow(70, '2026-10-20T00:00:00Z', {
      '5|STAC|CTS': { plan: [] },
      '6|STAC|ISP': { plan: [] },
    }, {
      reviews: [
        { planKey: '5|STAC|CTS', status: 'approved' },
        { planKey: '6|STAC|ISP', status: 'revision_requested' },
      ],
    }),
  ];
  pool.query = async (sql) => {
    if (sql.includes('jsonb_agg')) return { rows };
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const response = createResponse();
    await listHandler({ query: { currentOnly: 'true', publishedOnly: 'true' } }, response);

    assert.deepEqual(
      response.body.map((plan) => plan.value),
      ['70|5|STAC|CTS'],
    );
  } finally {
    pool.query = originalQuery;
  }
});

test('planner plan list still includes variants waiting for review', async () => {
  const originalQuery = pool.query;
  const rows = [
    planRow(81, '2026-10-21T00:00:00Z', { '5|STAC|CTS': { plan: [] } }),
  ];
  pool.query = async (sql) => {
    if (sql.includes('FROM plan p') && sql.includes('JOIN raport r')) return { rows };
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const response = createResponse();
    await listHandler({ query: { currentOnly: 'true' } }, response);

    assert.deepEqual(
      response.body.map((plan) => plan.value),
      ['81|5|STAC|CTS'],
    );
  } finally {
    pool.query = originalQuery;
  }
});

test('published-only last plan ignores a newer unapproved draft', async () => {
  const originalQuery = pool.query;
  const rows = [
    planRow(91, '2026-10-21T00:00:00Z', { '5|STAC|CTS': { plan: [{ name: 'Szkic' }] } }, {
      reviews: [{ planKey: '5|STAC|CTS', status: 'pending_review' }],
    }),
    planRow(90, '2026-10-20T00:00:00Z', { '5|STAC|CTS': { plan: [{ name: 'Zatwierdzony' }] } }, {
      reviews: [{ planKey: '5|STAC|CTS', status: 'approved' }],
    }),
  ];
  pool.query = async (sql) => {
    if (sql.includes('jsonb_agg')) return { rows };
    if (sql.includes('FROM global_plan_day_overrides')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const response = createResponse();
    await lastHandler({ query: { publishedOnly: 'true' } }, response);

    assert.equal(response.body.metadata.id_plan, 90);
    assert.equal(response.body.results['5|STAC|CTS'].plan[0].name, 'Zatwierdzony');
  } finally {
    pool.query = originalQuery;
  }
});

test('lecturer plan hides variants that are not approved yet', async () => {
  const originalQuery = pool.query;
  const rows = [
    planRow(101, '2026-10-21T00:00:00Z', {
      '5|STAC|CTS': { plan: [{ courseId: 1, name: 'Szkic', lecturer: 'Jan Nowak' }] },
    }, {
      reviews: [{ planKey: '5|STAC|CTS', status: 'pending_review' }],
    }),
    planRow(100, '2026-10-20T00:00:00Z', {
      '5|STAC|CTS': { plan: [{ courseId: 1, name: 'Zatwierdzony', lecturer: 'Jan Nowak' }] },
    }, {
      reviews: [{ planKey: '5|STAC|CTS', status: 'approved' }],
    }),
  ];
  pool.query = async (sql) => {
    if (sql.includes('jsonb_agg')) return { rows };
    if (sql.includes('FROM wykladowca')) {
      return { rows: [{ imie: 'Jan', nazwisko: 'Nowak' }] };
    }
    if (sql.includes('FROM global_plan_day_overrides')) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const response = createResponse();
    await lecturerHandler({ params: { lecturerId: '7' }, query: {} }, response);

    assert.equal(response.body.results['5|STAC|CTS'].plan[0].name, 'Zatwierdzony');
  } finally {
    pool.query = originalQuery;
  }
});
