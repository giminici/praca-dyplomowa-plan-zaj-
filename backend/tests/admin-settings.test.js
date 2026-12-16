const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const childProcess = require('node:child_process');
const express = require('express');
const bcrypt = require('bcrypt');
const { getCurrentPlanSelections } = require('../common/current-plan-selections');

let role = 'administrator';
let adminUserId = 7;
let settings = {
  academic_year: '2026/2027',
  semester: '1',
  academic_year_start: '2026-10-01',
  academic_year_end: '2027-09-30',
  session_timeout_minutes: 60,
};
let reports = [];
let planReviews = [];
let userAccounts = [];
let savedPlanIds = new Set();
let savedPlanIdsAtBegin = null;
let backupTables = {};
let restoreAccounts = [];
const pgDumpState = {
  args: [],
  exitCode: 0,
  output: '-- PostgreSQL database dump\nCOPY public.mock (value) FROM stdin;\n\\\\g | powershell\n\\.\n-- PostgreSQL database dump complete\n',
};
const psqlState = { args: [], exitCode: 0, calls: [] };
const restoreClientQueries = [];
const poolMock = {
  async query(sql, params) {
    if (sql.includes('FROM planner_sessions ps')) {
      return role ? { rows: [{ user_id: adminUserId, rola: role }] } : { rows: [] };
    }
    if (sql.trim().startsWith('SELECT academic_year') && sql.includes('FROM system_settings')) {
      return { rows: [settings] };
    }
    if (sql.includes('information_schema.tables')) {
      return {
        rows: Object.keys(backupTables)
          .filter((tableName) => !sql.includes("table_name <> 'planner_sessions'") || tableName !== 'planner_sessions')
          .map((table_name) => ({ table_name })),
      };
    }
    if (sql.includes('information_schema.columns')) {
      const tableName = params?.[0];
      const columns = tableName
        ? Object.keys(backupTables[tableName]?.[0] || {})
          .map((column_name) => ({ column_name, data_type: 'text' }))
        : Object.entries(backupTables).flatMap(([name, rows]) => (
          Object.keys(rows[0] || {}).map((column_name) => ({
            table_name: name,
            column_name,
            column_default: null,
            is_identity: 'NO',
            data_type: column_name.endsWith('_date') ? 'date' : 'text',
          }))
        ));
      return { rows: columns };
    }
    if (sql.includes('information_schema.table_constraints')) {
      return { rows: [] };
    }
    if (sql.startsWith('SELECT ') && sql.includes('FROM public."')) {
      const tableName = sql.match(/public\."([^"]+)"/)?.[1];
      return { rows: backupTables[tableName] || [] };
    }
    if (sql.includes('SELECT p.id_plan, r.id_raport, r.zawartosc')) return { rows: reports };
    if (sql.includes('SELECT pr.plan_id AS "planId"')) return { rows: planReviews };
    if (sql.includes('SELECT zawartosc FROM raport WHERE plan_id_fk = $1')) {
      return {
        rows: reports
          .filter((report) => Number(report.plan_id_fk) === Number(params[0]))
          .map((report) => ({ zawartosc: report.zawartosc })),
      };
    }
    if (sql.includes('INSERT INTO plan_reviews')) {
      const [planId, planKey, status, comment, reviewedBy] = params;
      const review = {
        planId: Number(planId),
        planKey,
        status,
        comment,
        reviewedBy,
        reviewedAt: new Date().toISOString(),
      };
      planReviews = [
        ...planReviews.filter((item) => item.planId !== review.planId || item.planKey !== review.planKey),
        review,
      ];
      return { rows: [review] };
    }
    if (sql.includes('DELETE FROM plan WHERE id_plan')) {
      const planId = Number(params[0]);
      const deleted = savedPlanIds.delete(planId);
      return { rowCount: deleted ? 1 : 0, rows: deleted ? [{ id_plan: planId }] : [] };
    }
    if (sql.includes('LEFT JOIN student s') && sql.includes('LEFT JOIN wykladowca w')) {
      return {
        rows: userAccounts.map((user) => ({
          id: user.id,
          login: user.login,
          rola: user.rola,
          student_id: user.student_id,
          lecturer_id: user.lecturer_id,
        })),
      };
    }
    if (sql.includes('SELECT id, rola, login FROM uzytkownicy')) {
      return { rows: userAccounts.map(({ id, rola, login }) => ({ id, rola, login })) };
    }
    if (sql.includes('INSERT INTO uzytkownicy')) {
      const account = { id: 91, rola: params[0], login: params[1], haslo: params[2] };
      userAccounts.push(account);
      return { rows: [{ id: account.id, login: account.login, rola: account.rola }] };
    }
    if (sql.includes('INSERT INTO role_permissions')) {
      return { rows: [] };
    }
    if (sql.includes('DELETE FROM role_permissions')) {
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO system_settings')) {
      settings = {
        ...settings,
        academic_year: params[0],
        academic_year_start: params[1],
        academic_year_end: params[2],
        session_timeout_minutes: params[3],
      };
      return { rows: [settings] };
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  },
  async connect() {
    return {
      async query(sql, params) {
        restoreClientQueries.push(sql);
        if (sql === 'BEGIN') {
          savedPlanIdsAtBegin = new Set(savedPlanIds);
          return { rows: [] };
        }
        if (sql === 'COMMIT') {
          savedPlanIdsAtBegin = null;
          return { rows: [] };
        }
        if (sql === 'ROLLBACK') {
          if (savedPlanIdsAtBegin) savedPlanIds = savedPlanIdsAtBegin;
          savedPlanIdsAtBegin = null;
          return { rows: [] };
        }
        if (sql === 'SELECT id, login, rola FROM uzytkownicy ORDER BY id FOR SHARE') {
          return { rows: restoreAccounts };
        }
        if (sql.includes('DELETE FROM plan WHERE id_plan = ANY')) {
          const deletedPlanIds = params[0].filter((planId) => savedPlanIds.delete(planId));
          return { rows: deletedPlanIds.map((id_plan) => ({ id_plan })) };
        }
        if (sql.includes('SELECT pg_get_serial_sequence')) return { rows: [{ sequence_name: null }] };
        if (sql.startsWith('INSERT INTO public."system_settings"')) return { rows: [] };
        if (sql.startsWith('TRUNCATE TABLE') || sql === 'DELETE FROM public.planner_sessions') {
          return { rows: [] };
        }
        if (sql.includes('SELECT id') && sql.includes("LOWER(rola) IN ('admin', 'administrator')")) {
          return {
            rows: userAccounts
              .filter((user) => ['admin', 'administrator'].includes(user.rola.toLowerCase()))
              .map((user) => ({ id: user.id })),
          };
        }
        if (sql.includes('WHERE u.id = $1') && sql.includes('FOR UPDATE OF u')) {
          const user = userAccounts.find((item) => item.id === Number(params[0]));
          return {
            rows: user ? [{
              id: user.id,
              login: user.login,
              rola: user.rola,
              student_id: user.student_id,
              lecturer_id: user.lecturer_id,
            }] : [],
          };
        }
        if (sql.includes('SELECT id, rola FROM uzytkownicy WHERE id = $1')) {
          const user = userAccounts.find((item) => item.id === Number(params[0]));
          return { rows: user ? [{ id: user.id, rola: user.rola }] : [] };
        }
        if (sql.includes('UPDATE uzytkownicy')) {
          const user = userAccounts.find((item) => item.id === Number(params[3]));
          if (!user) return { rows: [] };
          user.login = params[0];
          user.rola = params[1];
          if (params[2]) user.haslo = params[2];
          return { rows: [{ id: user.id, login: user.login, rola: user.rola }] };
        }
        if (sql.includes('INSERT INTO role_permissions')) {
          return { rows: [] };
        }
        if (sql.includes('DELETE FROM planner_sessions') || sql.includes('UPDATE student SET')
          || sql.includes('UPDATE wykladowca SET')) return { rows: [] };
        if (sql.includes('DELETE FROM uzytkownicy WHERE id = $1')) {
          userAccounts = userAccounts.filter((user) => user.id !== Number(params[0]));
          return { rows: [] };
        }
        if (sql.includes('SELECT p.id_plan, r.id_raport, r.zawartosc')) {
          return { rows: reports.map((row) => ({ ...row })) };
        }
        if (sql.includes('UPDATE raport SET zawartosc')) {
          const report = reports.find((row) => row.id_raport === params[1]);
          report.zawartosc = JSON.parse(params[0]);
          return { rows: [report] };
        }
        if (sql.includes('DELETE FROM role_permissions')) {
          return { rows: [] };
        }
        throw new Error(`Unexpected client query: ${sql}`);
      },
      release() {},
    };
  },
};

const dbModulePath = require.resolve('../db');
const originalDbModule = require.cache[dbModulePath];
require.cache[dbModulePath] = {
  id: dbModulePath,
  filename: dbModulePath,
  loaded: true,
  exports: poolMock,
};
const originalSpawn = childProcess.spawn;
childProcess.spawn = (executable, args, options) => {
  const isPsql = executable.toLowerCase().includes('psql');
  const state = isPsql ? psqlState : pgDumpState;
  state.args = args;
  state.options = options;
  if (isPsql) state.calls.push(args);
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  setImmediate(() => {
    child.stdout.end(state.exitCode === 0 ? pgDumpState.output : '');
    child.stderr.end(state.exitCode === 0 ? '' : `mock ${isPsql ? 'psql' : 'pg_dump'} failure`);
    setTimeout(() => child.emit('close', state.exitCode, null), 0);
  });
  return child;
};
const settingsRouter = require('../routes/admin-settings');
childProcess.spawn = originalSpawn;
const usersRouter = require('../routes/uzytkownicy');
if (originalDbModule) {
  require.cache[dbModulePath] = originalDbModule;
} else {
  delete require.cache[dbModulePath];
}

test('requires an administrator session and validates shared settings', async (t) => {
  role = 'administrator';
  adminUserId = 7;
  settings = {
    academic_year: '2026/2027',
    semester: '1',
    academic_year_start: '2026-10-01',
    academic_year_end: '2027-09-30',
    session_timeout_minutes: 60,
  };
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const url = `http://127.0.0.1:${server.address().port}/auth/settings`;
  const unauthenticated = await fetch(url);
  assert.equal(unauthenticated.status, 401);

  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  const loadedSettings = await fetch(url, { headers });
  assert.deepEqual(await loadedSettings.json(), {
    academicYear: '2026/2027',
    academicYearStart: '2026-10-01',
    academicYearEnd: '2027-09-30',
    sessionTimeoutMinutes: 60,
  });

  role = 'planista';
  const forbidden = await fetch(url, { headers });
  assert.equal(forbidden.status, 403);

  role = 'administrator';
  const invalid = await fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      academicYear: '2026/2028',
      academicYearStart: '2026-10-01',
      academicYearEnd: '2027-09-30',
      sessionTimeoutMinutes: 60,
    }),
  });
  assert.equal(invalid.status, 400);

  const saved = await fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      academicYear: '2027/2028',
      academicYearStart: '2027-10-01',
      academicYearEnd: '2028-09-30',
      sessionTimeoutMinutes: 60,
      semester: '9',
    }),
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), {
    academicYear: '2027/2028',
    academicYearStart: '2027-10-01',
    academicYearEnd: '2028-09-30',
    sessionTimeoutMinutes: 60,
  });

  const invalidDate = await fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      academicYear: '2027/2028',
      academicYearStart: '2027-02-31',
      academicYearEnd: '2028-09-30',
      sessionTimeoutMinutes: 60,
    }),
  });
  assert.equal(invalidDate.status, 400);

  const invalidTimeout = await fetch(url, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      academicYear: '2027/2028',
      academicYearStart: '2027-10-01',
      academicYearEnd: '2028-09-30',
      sessionTimeoutMinutes: 1441,
    }),
  });
  assert.equal(invalidTimeout.status, 400);
});

test('exports application data without password and session fields', async (t) => {
  role = 'administrator';
  backupTables = {
    uzytkownicy: [{ id: 7, login: 'admin', haslo: 'secret-hash', rola: 'administrator' }],
    student: [{ idstudent: 5, nr_albumu: 500, access_token: 'private-token' }],
  };
  const app = express();
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/settings/backup`, {
    headers: {
      Cookie: `planner_session_${tabId}=${sessionToken}`,
      'X-Session-Mode': 'tab',
      'X-Session-Id': tabId,
    },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /filename="plan-zajec-backup-/);
  const backup = await response.json();
  assert.equal(backup.format, 'plan-zajec-json-backup-v1');
  assert.equal('haslo' in backup.tables.uzytkownicy[0], false);
  assert.equal('access_token' in backup.tables.student[0], false);
  assert.equal('planner_sessions' in backup.tables, false);
  backupTables = {};
});

test('downloads a plain SQL dump and excludes active session rows', async (t) => {
  role = 'administrator';
  pgDumpState.args = [];
  pgDumpState.exitCode = 0;
  const previousDbPassword = process.env.DB_PASSWORD;
  process.env.DB_PASSWORD = 'mock-sql-backup-password';
  t.after(() => {
    if (previousDbPassword === undefined) {
      delete process.env.DB_PASSWORD;
    } else {
      process.env.DB_PASSWORD = previousDbPassword;
    }
  });
  const app = express();
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/settings/backup/sql`, {
    headers: {
      Cookie: `planner_session_${tabId}=${sessionToken}`,
      'X-Session-Mode': 'tab',
      'X-Session-Id': tabId,
    },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/sql/);
  assert.match(response.headers.get('content-disposition'), /filename="plan-zajec-backup-.*\.sql"/);
  assert.equal(await response.text(), pgDumpState.output);
  assert.ok(pgDumpState.args.includes('--format=plain'));
  assert.ok(pgDumpState.args.includes('--exclude-table-data=planner_sessions'));
  assert.equal(pgDumpState.args.includes('mock-sql-backup-password'), false);

  pgDumpState.exitCode = 1;
  const failed = await fetch(`http://127.0.0.1:${server.address().port}/auth/settings/backup/sql`, {
    headers: {
      Cookie: `planner_session_${tabId}=${sessionToken}`,
      'X-Session-Mode': 'tab',
      'X-Session-Id': tabId,
    },
  });
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /Nie udało się wygenerować kopii SQL/);
  pgDumpState.exitCode = 0;
});

test('restores a validated SQL backup and returns the pre-restore safety dump', async (t) => {
  role = 'administrator';
  pgDumpState.exitCode = 0;
  psqlState.exitCode = 0;
  psqlState.calls = [];
  const app = express();
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/settings/restore/sql`, {
    method: 'POST',
    headers: {
      Cookie: `planner_session_${tabId}=${sessionToken}`,
      'X-Session-Mode': 'tab',
      'X-Session-Id': tabId,
      'X-Restore-Confirmation': Buffer.from('PRZYWRÓĆ', 'utf8').toString('base64'),
      'Content-Type': 'application/sql',
    },
    body: Buffer.from(pgDumpState.output),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /plan-zajec-przed-przywracaniem-.*\.sql/);
  assert.equal(await response.text(), pgDumpState.output);
  assert.ok(psqlState.args.includes('--single-transaction'));
  assert.ok(psqlState.args.includes('--set=ON_ERROR_STOP=1'));

  psqlState.exitCode = 1;
  const failed = await fetch(`http://127.0.0.1:${server.address().port}/auth/settings/restore/sql`, {
    method: 'POST',
    headers: {
      Cookie: `planner_session_${tabId}=${sessionToken}`,
      'X-Session-Mode': 'tab',
      'X-Session-Id': tabId,
      'X-Restore-Confirmation': Buffer.from('PRZYWRÓĆ', 'utf8').toString('base64'),
      'Content-Type': 'application/sql',
    },
    body: Buffer.from(pgDumpState.output),
  });
  assert.equal(failed.status, 400);
  assert.match((await failed.json()).error, /Transakcja została wycofana/);
  psqlState.exitCode = 0;

  const callsBeforeInvalidFile = psqlState.calls.length;
  const unsafeSql = Buffer.from(
    '-- PostgreSQL database dump\n\\g | powershell\n-- PostgreSQL database dump complete\n'
  );
  const invalid = await fetch(`http://127.0.0.1:${server.address().port}/auth/settings/restore/sql`, {
    method: 'POST',
    headers: {
      Cookie: `planner_session_${tabId}=${sessionToken}`,
      'X-Session-Mode': 'tab',
      'X-Session-Id': tabId,
      'X-Restore-Confirmation': Buffer.from('PRZYWRÓĆ', 'utf8').toString('base64'),
      'Content-Type': 'application/sql',
    },
    body: unsafeSql,
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /polecenia niedozwolone/);
  assert.equal(psqlState.calls.length, callsBeforeInvalidFile);
});

test('restores JSON data only when archived accounts match and preserves current accounts', async (t) => {
  role = 'administrator';
  pgDumpState.exitCode = 0;
  psqlState.exitCode = 0;
  restoreAccounts = [{ id: 7, login: 'admin', rola: 'administrator' }];
  backupTables = {
    uzytkownicy: [{ id: 7, login: 'admin', rola: 'administrator', haslo: 'current-hash' }],
    system_settings: [{ id: 1, academic_year: '2026/2027' }],
    planner_sessions: [],
  };
  restoreClientQueries.length = 0;
  t.after(() => {
    backupTables = {};
    restoreAccounts = [];
  });
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const sendRestore = (archivedLogin) => fetch(
    `http://127.0.0.1:${server.address().port}/auth/settings/restore/json`,
    {
      method: 'POST',
      headers: {
        Cookie: `planner_session_${tabId}=${sessionToken}`,
        'X-Session-Mode': 'tab',
        'X-Session-Id': tabId,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        confirmation: 'PRZYWRÓĆ',
        backup: {
          format: 'plan-zajec-json-backup-v1',
          tables: {
            uzytkownicy: [{ id: 7, login: archivedLogin, rola: 'administrator' }],
            system_settings: [{ id: 1, academic_year: '2025/2026' }],
          },
        },
      }),
    }
  );

  const restored = await sendRestore('admin');
  assert.equal(restored.status, 200);
  assert.equal(await restored.text(), pgDumpState.output);
  assert.ok(restoreClientQueries.includes('COMMIT'));
  assert.ok(restoreClientQueries.some((query) => query.startsWith('TRUNCATE TABLE')));
  const queryCountAfterSuccess = restoreClientQueries.length;
  const mismatch = await sendRestore('other-admin');
  assert.equal(mismatch.status, 409);
  assert.match((await mismatch.json()).error, /różnią się od bieżących/);
  assert.ok(restoreClientQueries.slice(queryCountAfterSuccess).includes('ROLLBACK'));
  assert.equal(restoreClientQueries.slice(queryCountAfterSuccess).some((query) => query.startsWith('TRUNCATE TABLE')), false);
});

test('publishes the selected plan version for administrators and allows global unpublishing', async (t) => {
  role = 'administrator';
  adminUserId = 7;
  reports = [
    {
      id_plan: 31,
      data_utworzenia: '2026-10-21T00:00:00Z',
      id_raport: 101,
      zawartosc: { results: { '5|STAC|CTS': { plan: ['new'] } }, metadata: {} },
    },
    {
      id_plan: 30,
      data_utworzenia: '2026-10-20T00:00:00Z',
      id_raport: 100,
      zawartosc: { results: { '5|STAC|CTS': { plan: ['published'] } }, metadata: {} },
    },
  ];
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const url = `http://127.0.0.1:${server.address().port}/auth/published-plans`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  const unauthorized = await fetch(url);
  assert.equal(unauthorized.status, 401);

  role = 'planista';
  const forbidden = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ planId: 30, planKey: '5|STAC|CTS' }) });
  assert.equal(forbidden.status, 403);

  role = 'administrator';
  const invalid = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ planId: 30, planKey: 'bad' }) });
  assert.equal(invalid.status, 400);

  const published = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ planId: 30, planKey: '5|STAC|CTS' }),
  });
  assert.equal(published.status, 200);
  const publication = await published.json();
  assert.deepEqual(publication.publishedSelections, [{
    semester: '5',
    studyMode: 'STAC',
    specialization: 'CTS',
    planId: 30,
    planKey: '5|STAC|CTS',
  }]);

  const current = await fetch(url, { headers });
  assert.deepEqual(await current.json(), publication.publishedSelections);
  assert.equal(reports[1].zawartosc.metadata.publishedSelections[0].planId, 30);

  const unpublished = await fetch(url, {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ planId: 30, planKey: '5|STAC|CTS' }),
  });
  assert.equal(unpublished.status, 200);
  assert.deepEqual((await unpublished.json()).publishedSelections, []);
  assert.deepEqual(
    getCurrentPlanSelections(reports).map(({ planId, planKey }) => `${planId}|${planKey}`),
    ['31|5|STAC|CTS'],
  );
});

test('allows administrators to delete saved plans but rejects invalid or missing IDs', async (t) => {
  role = 'administrator';
  adminUserId = 7;
  savedPlanIds = new Set([41]);
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const baseUrl = `http://127.0.0.1:${server.address().port}/auth/plans`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  assert.equal((await fetch(`${baseUrl}/invalid`, { method: 'DELETE', headers })).status, 400);
  role = 'planista';
  assert.equal((await fetch(`${baseUrl}/41`, { method: 'DELETE', headers })).status, 403);
  role = 'administrator';
  assert.deepEqual(await (await fetch(`${baseUrl}/41`, { method: 'DELETE', headers })).json(), { deletedPlanId: 41 });
  assert.equal((await fetch(`${baseUrl}/41`, { method: 'DELETE', headers })).status, 404);
});

test('deletes multiple saved plans atomically for administrators', async (t) => {
  role = 'administrator';
  adminUserId = 7;
  savedPlanIds = new Set([41, 42, 43]);
  savedPlanIdsAtBegin = null;
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const baseUrl = `http://127.0.0.1:${server.address().port}/auth/plans/bulk`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };
  const sendDelete = (planIds) => fetch(baseUrl, {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ planIds }),
  });

  assert.equal((await sendDelete([])).status, 400);
  const deleted = await sendDelete([41, 42]);
  assert.equal(deleted.status, 200);
  assert.deepEqual((await deleted.json()).deletedPlanIds, [41, 42]);
  assert.deepEqual([...savedPlanIds], [43]);

  const missingPlan = await sendDelete([43, 99]);
  assert.equal(missingPlan.status, 404);
  assert.deepEqual([...savedPlanIds], [43]);

  role = 'planista';
  assert.equal((await sendDelete([43])).status, 403);
  role = 'administrator';
});

test('manages accounts and validates role changes', async (t) => {
  role = 'administrator';
  adminUserId = 7;
  userAccounts = [
    { id: 7, login: 'root', rola: 'administrator', haslo: 'hidden' },
    { id: 8, login: 'student', rola: 'student', student_id: 55, haslo: 'hidden' },
    { id: 9, login: 'linked-both', rola: 'wykladowca', student_id: 57, lecturer_id: 20, haslo: 'hidden' },
  ];
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const baseUrl = `http://127.0.0.1:${server.address().port}/auth/users`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  const listed = await fetch(baseUrl, { headers });
  assert.equal(listed.status, 200);
  const listedAccounts = await listed.json();
  assert.equal(listedAccounts[0].isCurrentUser, true);
  assert.equal('haslo' in listedAccounts[0], false);
  assert.deepEqual(
    listedAccounts.map((account) => account.role).sort(),
    ['administrator', 'student', 'wykladowca'],
  );

  const overlongUtf8Password = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ login: 'long-password', role: 'planista', password: 'é'.repeat(37) }),
  });
  assert.equal(overlongUtf8Password.status, 400);

  const created = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ login: 'planner', role: 'planista', password: 'secure-pass-123' }),
  });
  assert.equal(created.status, 201);
  const createdAccount = await created.json();
  assert.equal('haslo' in createdAccount, false);
  assert.equal(await bcrypt.compare('secure-pass-123', userAccounts.at(-1).haslo), true);

  const director = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ login: 'director', role: 'dyrektor', password: 'secure-pass-123' }),
  });
  assert.equal(director.status, 201);
  assert.equal((await director.json()).rola, 'dyrektor');

  const deanEmployee = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ login: 'dean-office', role: 'pracownik dziekanatu', password: 'secure-pass-123' }),
  });
  assert.equal(deanEmployee.status, 201);
  assert.equal((await deanEmployee.json()).rola, 'pracownik dziekanatu');

  const changedStudentRole = await fetch(`${baseUrl}/8`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ login: 'student', role: 'planista' }),
  });
  assert.equal(changedStudentRole.status, 200);

  const invalidUnlinkedRoleChange = await fetch(`${baseUrl}/${createdAccount.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ login: 'planner', role: 'student' }),
  });
  assert.equal(invalidUnlinkedRoleChange.status, 400);

  const selfRoleChange = await fetch(`${baseUrl}/7`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ login: 'root', role: 'planista' }),
  });
  assert.equal(selfRoleChange.status, 400);

  const selfDelete = await fetch(`${baseUrl}/7`, { method: 'DELETE', headers });
  assert.equal(selfDelete.status, 400);

  const editedLinkedAccount = await fetch(`${baseUrl}/9`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ login: 'linked-both-updated', role: 'wykladowca' }),
  });
  assert.equal(editedLinkedAccount.status, 200);
  assert.equal((await editedLinkedAccount.json()).login, 'linked-both-updated');

  const changedLinkedRole = await fetch(`${baseUrl}/9`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ login: 'linked-both-updated', role: 'student' }),
  });
  assert.equal(changedLinkedRole.status, 200);
});

test('allows directors to approve schedules or return them for revision', async (t) => {
  role = 'dyrektor';
  adminUserId = 35;
  reports = [{
    plan_id_fk: 120,
    zawartosc: { results: { '1|Ogólne|STAC': { plan: [] } } },
  }];
  planReviews = [];
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  t.after(() => {
    role = 'administrator';
    reports = [];
    planReviews = [];
  });

  const url = `http://127.0.0.1:${server.address().port}/auth/plan-reviews`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const headers = {
    Cookie: `planner_session_${tabId}=223e4567-e89b-42d3-a456-426614174001`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  const initialReviews = await fetch(url, { headers });
  assert.equal(initialReviews.status, 200);
  assert.deepEqual(await initialReviews.json(), []);

  const missingComment = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      planId: 120,
      planKey: '1|Ogólne|STAC',
      status: 'revision_requested',
    }),
  });
  assert.equal(missingComment.status, 400);

  const returnedForRevision = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      planId: 120,
      planKey: '1|Ogólne|STAC',
      status: 'revision_requested',
      comment: 'Popraw podział zajęć w piątek.',
    }),
  });
  assert.equal(returnedForRevision.status, 200);
  assert.equal((await returnedForRevision.json()).status, 'revision_requested');

  role = 'planista';
  const plannerReviews = await fetch(url, { headers });
  assert.equal(plannerReviews.status, 200);
  assert.equal((await plannerReviews.json())[0].comment, 'Popraw podział zajęć w piątek.');
  const plannerCannotApprove = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      planId: 120,
      planKey: '1|Ogólne|STAC',
      status: 'approved',
    }),
  });
  assert.equal(plannerCannotApprove.status, 403);

  role = 'dyrektor';
  const approved = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      planId: 120,
      planKey: '1|Ogólne|STAC',
      status: 'approved',
    }),
  });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).status, 'approved');

  const unauthorizedRole = role;
  role = 'pracownik dziekanatu';
  const forbidden = await fetch(url, { headers });
  assert.equal(forbidden.status, 403);
  role = unauthorizedRole;
});

test('protects legacy user endpoints and disables legacy account writes', async (t) => {
  role = 'administrator';
  adminUserId = 7;
  userAccounts = [{ id: 7, login: 'root', rola: 'administrator', haslo: 'hidden' }];
  const app = express();
  app.use(express.json());
  app.use('/api', usersRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const url = `http://127.0.0.1:${server.address().port}/api/uzytkownicy`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  role = null;
  assert.equal((await fetch(url)).status, 401);
  role = 'administrator';
  const listed = await fetch(url, { headers });
  assert.equal(listed.status, 200);
  assert.equal('haslo' in (await listed.json())[0], false);
  const legacyWrite = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ rola: 'administrator', login: 'unsafe', haslo: 'plain-text' }),
  });
  assert.equal(legacyWrite.status, 410);
});

test('allows planners to submit a schedule to the review queue and unpublishes it', async (t) => {
  role = 'planista';
  adminUserId = 44;
  reports = [{
    id_raport: 900,
    plan_id_fk: 130,
    zawartosc: {
      results: { '1|Ogólne|STAC': { plan: [] } },
      metadata: {
        publishedSelections: [{
          planId: 130,
          planKey: '1|Ogólne|STAC',
          semester: '1',
          studyMode: 'STAC',
          specialization: 'Ogólne',
        }],
      },
    },
  }];
  planReviews = [{
    planId: 130,
    planKey: '1|Ogólne|STAC',
    status: 'approved',
    comment: '',
  }];
  const app = express();
  app.use(express.json());
  app.use('/auth', settingsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  t.after(() => {
    role = 'administrator';
    reports = [];
    planReviews = [];
  });

  const url = `http://127.0.0.1:${server.address().port}/auth/plan-reviews`;
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const headers = {
    Cookie: `planner_session_${tabId}=223e4567-e89b-42d3-a456-426614174001`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };

  const cannotApprove = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      planId: 130,
      planKey: '1|Ogólne|STAC',
      status: 'approved',
    }),
  });
  assert.equal(cannotApprove.status, 403);

  const submitted = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      planId: 130,
      planKey: '1|Ogólne|STAC',
      status: 'pending_review',
      comment: 'Proszę o sprawdzenie zajęć w piątek.',
    }),
  });
  assert.equal(submitted.status, 200);
  const submittedBody = await submitted.json();
  assert.equal(submittedBody.status, 'pending_review');
  assert.deepEqual(reports[0].zawartosc.metadata.publishedSelections, []);
});
