const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const express = require('express');

const existingSubject = {
  idprzedmiotu: 9,
  kierunek: 'IDSI',
};
const queries = [];
const poolMock = {
  async query(sql, params = []) {
    queries.push({ sql, params });
    if (sql.includes('SELECT * FROM przedmiot where idprzedmiotu= $1')) {
      return { rows: [existingSubject] };
    }
    if (sql.includes('INSERT INTO przedmiot')) {
      return { rows: [{ idprzedmiotu: 10, nazwa: params[0], kierunek: params[5] }] };
    }
    if (sql.includes('UPDATE przedmiot SET')) {
      return { rows: [{ idprzedmiotu: params[8], nazwa: params[0], kierunek: params[5] }] };
    }
    throw new Error(`Unexpected subject query: ${sql}`);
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
const subjectRouter = require('../routes/przedmiot');
if (originalDbModule) {
  require.cache[dbModulePath] = originalDbModule;
} else {
  delete require.cache[dbModulePath];
}

test('subject create and edit persist validated direction codes', async (t) => {
  queries.length = 0;
  const app = express();
  app.use(express.json());
  app.use(subjectRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const createdResponse = await fetch(`${baseUrl}/przedmiot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nazwa: 'Analiza', kierunek: 'IDSI' }),
  });
  assert.equal(createdResponse.status, 201);
  assert.equal((await createdResponse.json()).kierunek, 'IDSI');
  assert.equal(queries.at(-1).params[5], 'IDSI');

  const invalidQueryCount = queries.length;
  const invalidResponse = await fetch(`${baseUrl}/przedmiot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nazwa: 'Błędny kierunek', kierunek: 'MAT' }),
  });
  assert.equal(invalidResponse.status, 400);
  assert.equal(queries.length, invalidQueryCount);

  const updatedResponse = await fetch(`${baseUrl}/przedmiot/9`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nazwa: 'Algorytmy', kierunek: 'INF+IDSI' }),
  });
  assert.equal(updatedResponse.status, 200);
  assert.equal((await updatedResponse.json()).kierunek, 'INF+IDSI');
  assert.equal(queries.at(-1).params[5], 'INF+IDSI');
});
