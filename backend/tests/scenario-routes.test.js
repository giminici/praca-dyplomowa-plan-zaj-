const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const pool = require('../db');
const planRouter = require('../routes/plan');

const createReport = () => ({
  results: {
    '1|Ogólne|STAC': {
      plan: [
        {
          courseId: 10,
          name: 'Programowanie',
          type: 'Wykład',
          group: 'G1',
          lecturer: 'Jan Kowalski',
          day: 'Poniedziałek',
          time: '08:00 - 09:30',
          room: 'A101',
        },
      ],
      unscheduled: [],
    },
  },
});

const scenarioRow = (id, name, report = createReport()) => ({
  id_plan: id,
  data_utworzenia: '2026-12-17T10:00:00.000Z',
  opis: name,
  study_mode: 'STAC',
  selected_semesters: ['1|STAC|INF'],
  scenario_name: name,
  scenario_description: 'Opis scenariusza',
  optimization_profile: 'compact',
  scenario_metadata: { optimizationProfileLabel: 'Zwarty (dla studentów)' },
  zawartosc: report,
});

const exportRow = {
  plan_id: 1,
  zajecia_id: 10,
  day_of_week: 'Poniedzialek',
  start_time: '08:00:00',
  end_time: '09:30:00',
  przedmiot: 'Programowanie',
  typ: 'Wykład',
  wykladowca: 'Jan Kowalski',
  sala: 'A101',
  budynek: 'A',
  grupa_nazwa: 'G1',
};

test('endpointy scenariuszy i eksportu CSV/ICS planu', async (t) => {
  const originalQuery = pool.query;
  const queries = [];
  pool.query = async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('UPDATE plan')) {
      return {
        rows: [{
          id_plan: params[4],
          scenario_name: params[1],
          scenario_description: params[3],
          data_utworzenia: '2026-12-17T10:00:00.000Z',
          opis: 'Stara nazwa',
          study_mode: 'STAC',
          selected_semesters: ['1|STAC|INF'],
          optimization_profile: 'compact',
        }],
      };
    }
    if (sql.includes('WHERE p.id_plan = ANY')) {
      return { rows: [scenarioRow(1, 'Wariant A'), scenarioRow(2, 'Wariant B')] };
    }
    if (sql.includes('FROM plan p') && sql.includes('JOIN raport r')) {
      return { rows: [scenarioRow(1, 'Wariant A'), scenarioRow(2, 'Wariant B')] };
    }
    if (sql.includes('FROM plan_zajec pz')) {
      return { rows: [exportRow] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  const app = express();
  app.use(express.json());
  app.use('/api/plan', planRouter);
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    res.status(500).json({ error: err.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    pool.query = originalQuery;
    await new Promise((resolve) => server.close(resolve));
  });

  const listRes = await fetch(`${baseUrl}/api/plan/scenarios`);
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.equal(list.length, 2);
  assert.equal(list[0].scenarioName, 'Wariant A');
  assert.equal(list[0].summary.scheduledCount, 1);
  assert.equal(list[0].optimizationProfile, 'compact');

  const compareRes = await fetch(`${baseUrl}/api/plan/scenarios/compare?ids=1,2`);
  assert.equal(compareRes.status, 200);
  const comparison = await compareRes.json();
  assert.equal(comparison.base.id, 1);
  assert.equal(comparison.target.id, 2);
  assert.ok(comparison.comparison.totals);

  const updateRes = await fetch(`${baseUrl}/api/plan/scenarios/1`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenarioName: 'Nowa nazwa', scenarioDescription: 'Nowy opis' }),
  });
  assert.equal(updateRes.status, 200);
  const updated = await updateRes.json();
  assert.equal(updated.scenarioName, 'Nowa nazwa');
  assert.equal(updated.description, 'Nowy opis');

  const compareBadRes = await fetch(`${baseUrl}/api/plan/scenarios/compare?ids=1`);
  assert.equal(compareBadRes.status, 400);

  const csvRes = await fetch(`${baseUrl}/api/plan/export/1/csv`);
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
  const csv = await csvRes.text();
  assert.match(csv, /Programowanie/);
  assert.match(csv, /Jan Kowalski/);

  const icsRes = await fetch(`${baseUrl}/api/plan/export/1/ics`);
  assert.equal(icsRes.status, 200);
  assert.match(icsRes.headers.get('content-type') || '', /text\/calendar/);
  const ics = await icsRes.text();
  assert.ok(ics.startsWith('BEGIN:VCALENDAR'));
  assert.match(ics, /SUMMARY:Programowanie/);

  assert.ok(queries.some((entry) => entry.sql.includes('UPDATE plan')));
});
