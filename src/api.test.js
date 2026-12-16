import assert from 'node:assert/strict';
import test from 'node:test';
import { apiFetch } from './api.js';

test('apiFetch adds readable schedule-conflict details and preserves response data', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: 'Wybrana godzina jest zajęta.',
    conflicts: [{
      name: 'Algebra',
      day: 'Poniedziałek',
      time: '09:00 - 10:00',
      semesters: ['2'],
      resources: ['prowadzący', 'sala'],
    }],
  }), {
    status: 409,
    headers: { 'Content-Type': 'application/json' },
  });

  try {
    await assert.rejects(
      apiFetch('/plan/12/manual-entry', { method: 'POST' }),
      (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.details.conflicts[0].name, 'Algebra');
        assert.match(error.message, /Algebra — Poniedziałek, 09:00 - 10:00; semestr 2; wspólny zasób: prowadzący, sala/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('apiFetch uses a per-tab session identifier and clears it on logout', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const storedValues = new Map();
  globalThis.window = {
    crypto: { randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' },
    sessionStorage: {
      getItem: (key) => storedValues.get(key) || null,
      setItem: (key, value) => storedValues.set(key, value),
      removeItem: (key) => storedValues.delete(key),
    },
  };
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const body = url.endsWith('/auth/login')
      ? { user: { login: 'test' } }
      : { ok: true };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    await apiFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'test' }) });
    await apiFetch('/auth/session');
    await apiFetch('/auth/session/release', { method: 'POST' });

    assert.equal(requests[0].options.headers['X-Session-Mode'], 'tab');
    assert.equal(requests[0].options.headers['X-Session-Id'], '123e4567-e89b-42d3-a456-426614174000');
    assert.equal(requests[1].options.headers['X-Session-Id'], requests[0].options.headers['X-Session-Id']);
    assert.equal(requests[2].options.headers['X-Session-Id'], requests[0].options.headers['X-Session-Id']);
    assert.equal(requests[0].options.headers.Authorization, undefined);
    assert.equal(storedValues.has('planner_tab_id'), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});

test('apiFetch returns a blob when requested without JSON parsing', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {
    crypto: { randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
  };
  globalThis.fetch = async () => new Response('-- SQL backup', {
    status: 200,
    headers: { 'Content-Type': 'application/sql' },
  });

  try {
    const blob = await apiFetch('/auth/settings/backup/sql', { responseType: 'blob' });
    assert.equal(await blob.text(), '-- SQL backup');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});
