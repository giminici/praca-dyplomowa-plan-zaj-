const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const {
  securityHeaders,
  createCorsOriginHandler,
  createLoginRateLimiter,
  hashPasswordIfNeeded,
  isBcryptHash,
} = require('../middleware/security');

const createResponse = () => {
  const headers = {};
  return {
    headers,
    removeHeader(name) { delete headers[name]; },
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
  };
};

test('securityHeaders ustawia nagłówki bezpieczeństwa i HSTS tylko dla HTTPS', () => {
  const res = createResponse();
  let nextCalled = false;
  securityHeaders({ headers: {}, secure: false }, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.ok(res.headers['content-security-policy']);
  assert.equal(res.headers['strict-transport-security'], undefined);

  const secureRes = createResponse();
  securityHeaders({ headers: {}, secure: true }, secureRes, () => {});
  assert.ok(secureRes.headers['strict-transport-security'].includes('max-age=31536000'));
});

test('CORS domyślnie dopuszcza lokalny dev i blokuje obce originy', () => {
  const handler = createCorsOriginHandler([]);
  const check = (origin) => new Promise((resolve) => handler(origin, (err, allowed) => resolve({ err, allowed })));
  return Promise.all([
    check('http://localhost:5173'),
    check('https://evil.example'),
    check(undefined),
  ]).then(([local, evil, noOrigin]) => {
    assert.equal(local.allowed, true);
    assert.equal(evil.allowed, false);
    assert.equal(noOrigin.allowed, true);
  });
});

test('login rate limiter blokuje po przekroczeniu limitu i resetuje stan', () => {
  const limiter = createLoginRateLimiter({ maxAttempts: 3, windowMs: 1000, blockMs: 1000 });
  const key = '127.0.0.1|user';
  assert.equal(limiter.check(key).blocked, false);
  limiter.recordFailure(key);
  limiter.recordFailure(key);
  assert.equal(limiter.check(key).blocked, false);
  const blocked = limiter.recordFailure(key);
  assert.equal(blocked.blocked, true);
  assert.equal(limiter.check(key).blocked, true);
  limiter.reset(key);
  assert.equal(limiter.check(key).blocked, false);
});

test('hashPasswordIfNeeded hashuje hasła jawnie i nie podwaja hashy bcrypt', async () => {
  const hashed = await hashPasswordIfNeeded('tajne-haslo', bcrypt);
  assert.equal(isBcryptHash(hashed), true);
  assert.notEqual(hashed, 'tajne-haslo');
  const again = await hashPasswordIfNeeded(hashed, bcrypt);
  assert.equal(again, hashed);
  assert.equal(await hashPasswordIfNeeded('', bcrypt), null);
});
