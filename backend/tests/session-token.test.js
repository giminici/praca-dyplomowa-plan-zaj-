const assert = require('node:assert/strict');
const test = require('node:test');
const { getSessionCookieName, getSessionToken } = require('../common/session-token');

const tabA = '123e4567-e89b-42d3-a456-426614174000';
const tabB = '123e4567-e89b-42d3-b456-426614174001';
const tokenA = '123e4567-e89b-42d3-b456-426614174002';
const tokenB = '123e4567-e89b-42d3-b456-426614174003';

const makeRequest = (headers = {}) => ({
  headers,
  get(name) {
    return headers[name.toLowerCase()];
  },
});

test('tab sessions select their own HttpOnly cookie from the shared cookie jar', () => {
  const request = makeRequest({
    'x-session-mode': 'tab',
    'x-session-id': tabA,
    cookie: `planner_session_${tabA}=${tokenA}; planner_session_${tabB}=${tokenB}; planner_session=legacy`,
  });

  assert.equal(getSessionToken(request), tokenA);
  assert.equal(getSessionCookieName(request), `planner_session_${tabA}`);
});

test('tab sessions do not inherit a shared cookie when they have no token', () => {
  const request = makeRequest({
    'x-session-mode': 'tab',
    'x-session-id': '123e4567-e89b-42d3-b456-426614174004',
    cookie: `planner_session_${tabA}=${tokenA}; planner_session=legacy`,
  });

  assert.equal(getSessionToken(request), null);
});

test('tab sessions reject requests without a valid tab identifier', () => {
  const request = makeRequest({
    'x-session-mode': 'tab',
    cookie: `planner_session=${tokenA}`,
  });

  assert.equal(getSessionToken(request), null);
  assert.equal(getSessionCookieName(request), null);
});

test('legacy clients continue to authenticate with the session cookie', () => {
  const request = makeRequest({ cookie: `other=value; planner_session=${tokenA}` });

  assert.equal(getSessionToken(request), tokenA);
});
