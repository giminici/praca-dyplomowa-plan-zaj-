const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const express = require('express');
const bcrypt = require('bcrypt');

const userRecord = {
  id: 21,
  uzytkownicy_id: 21,
  rola: 'student',
  login: 'test-student',
  haslo: '',
  idwykladowca: null,
  idstudent: 5,
  nr_albumu: '500',
};
const createdSessions = [];
const sessionValidationQueries = [];
let sessionExpired = false;
const poolMock = {
  async query(sql) {
    if (sql.includes('UPDATE planner_sessions')) {
      sessionValidationQueries.push(sql);
      return { rows: sessionExpired ? [] : [{ user_id: userRecord.id }] };
    }
    if (sql.includes('WHERE u.login = $1')) return { rows: [userRecord] };
    if (sql.includes('WHERE u.id = $1')) return { rows: [userRecord] };
    throw new Error(`Unexpected pool query: ${sql}`);
  },
  async connect() {
    return {
      async query(sql, params) {
        const query = sql.trim();
        if (query === 'BEGIN' || query === 'COMMIT' || query === 'ROLLBACK') {
          return { rows: [] };
        }
        if (query.includes('SELECT session_timeout_minutes')) {
          return { rows: [{ session_timeout_minutes: 60 }] };
        }
        if (query.includes('DELETE FROM planner_sessions')) return { rows: [] };
        if (query.includes('INSERT INTO planner_sessions')) {
          createdSessions.push({ userId: params[0], sessionToken: params[1] });
          return { rows: [] };
        }
        throw new Error(`Unexpected session query: ${query}`);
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
const authRouter = require('../routes/auth');
if (originalDbModule) {
  require.cache[dbModulePath] = originalDbModule;
} else {
  delete require.cache[dbModulePath];
}

test('allows concurrent logins for the same non-planner account', async (t) => {
  userRecord.haslo = await bcrypt.hash('test-password', 4);
  createdSessions.length = 0;

  const app = express();
  app.use(express.json());
  app.use(authRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const tabIds = [
    '123e4567-e89b-42d3-a456-426614174000',
    '123e4567-e89b-42d3-b456-426614174001',
  ];
  const responses = await Promise.all(tabIds.map((tabId) => fetch(
    `http://127.0.0.1:${server.address().port}/auth/login`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Mode': 'tab',
        'X-Session-Id': tabId,
      },
      body: JSON.stringify({ username: userRecord.login, password: 'test-password' }),
    }
  )));

  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(createdSessions.length, 2);
  assert.deepEqual(createdSessions.map((session) => session.userId), [userRecord.id, userRecord.id]);
  assert.notEqual(createdSessions[0].sessionToken, createdSessions[1].sessionToken);
  tabIds.forEach((tabId, index) => {
    assert.match(responses[index].headers.get('set-cookie'), new RegExp(`planner_session_${tabId}=`));
  });
});

test('rejects idle sessions during restore and heartbeat', async (t) => {
  sessionExpired = true;
  sessionValidationQueries.length = 0;
  const app = express();
  app.use(express.json());
  app.use(authRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const tabId = '123e4567-e89b-42d3-a456-426614174000';
  const sessionToken = '223e4567-e89b-42d3-a456-426614174001';
  const headers = {
    Cookie: `planner_session_${tabId}=${sessionToken}`,
    'X-Session-Mode': 'tab',
    'X-Session-Id': tabId,
    'Content-Type': 'application/json',
  };
  const baseUrl = `http://127.0.0.1:${server.address().port}/auth/session`;

  const restored = await fetch(baseUrl, { headers });
  assert.equal(restored.status, 401);
  const heartbeat = await fetch(`${baseUrl}/heartbeat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  assert.equal(heartbeat.status, 409);
  assert.equal(sessionValidationQueries.length, 2);
  assert.ok(sessionValidationQueries.every((query) => (
    query.includes('system_settings') && query.includes("INTERVAL '1 minute'")
  )));
  sessionExpired = false;
});
