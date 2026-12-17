const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_USER = process.env.DB_USER || 'test';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'test';
process.env.DB_HOST = process.env.DB_HOST || '127.0.0.1';
process.env.DB_PORT = process.env.DB_PORT || '5432';
process.env.DB_DATABASE = process.env.DB_DATABASE || 'test';
process.env.INTEGRATION_API_KEY = 'test-integration-key';

const app = require('../index');
const pool = require('../db');

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test('endpoint statusu integracji i profile działają bez bazy danych', async () => {
  const statusRes = await fetch(`${baseUrl}/api/integrations/status`);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(statusRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(statusRes.headers.get('x-powered-by'), null);
  assert.match(statusRes.headers.get('content-security-policy') || '', /default-src 'none'/);
  assert.equal(statusRes.headers.get('cache-control'), 'no-store');

  const payload = await statusRes.json();
  assert.equal(payload.integrations.calendar.enabled, true);
  assert.equal(payload.integrations.api.enabled, true);

  const profilesRes = await fetch(`${baseUrl}/api/planista/profiles`);
  assert.equal(profilesRes.status, 200);
  const profilesPayload = await profilesRes.json();
  assert.ok(Array.isArray(profilesPayload.profiles));
  assert.ok(profilesPayload.profiles.some((profile) => profile.id === 'balanced'));
});

test('CORS dopuszcza lokalny origin i blokuje obce originy', async () => {
  const local = await fetch(`${baseUrl}/api/integrations/status`, {
    headers: { Origin: 'http://localhost:5173' },
  });
  assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5173');

  const evil = await fetch(`${baseUrl}/api/integrations/status`, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('integracje wymagają poprawnego klucza API', async () => {
  const missing = await fetch(`${baseUrl}/api/integrations/plans/1/export`);
  assert.equal(missing.status, 401);

  const wrong = await fetch(`${baseUrl}/api/integrations/plans/1/export`, {
    headers: { 'X-Integration-Key': 'zly-klucz' },
  });
  assert.equal(wrong.status, 401);
});

test('nieprawidłowy JSON zwraca 400 zamiast 500', async () => {
  const res = await fetch(`${baseUrl}/api/integrations/plans/import`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Integration-Key': 'test-integration-key',
    },
    body: '{"niepoprawny":',
  });
  assert.equal(res.status, 400);
  const payload = await res.json();
  assert.equal(payload.message, 'Nieprawidłowy format JSON');
});
