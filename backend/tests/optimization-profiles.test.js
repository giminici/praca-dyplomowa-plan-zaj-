const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_PROFILE_ID,
  getOptimizationProfiles,
  resolveOptimizationProfile,
} = require('../common/optimization-profiles');

test('lista profili zawiera profil domyślny i unikalne identyfikatory', () => {
  const profiles = getOptimizationProfiles();
  assert.ok(profiles.length >= 4);
  const ids = profiles.map((profile) => profile.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(DEFAULT_PROFILE_ID));
});

test('resolveOptimizationProfile używa wag profilu, gdy nie podano nadpisań', () => {
  const compact = resolveOptimizationProfile('compact');
  assert.equal(compact.id, 'compact');
  assert.equal(compact.windowPreference, 100);
  assert.ok(compact.latePreference > 0);
  assert.ok(compact.spreadPreference < 50);
});

test('resolveOptimizationProfile nadpisuje i ogranicza jawne wartości oraz fallbackuje nieznany profil', () => {
  const resolved = resolveOptimizationProfile('nie-istnieje', {
    windowPreference: 900,
    latePreference: -20,
    spreadPreference: 'abc',
    maxHour: 17,
    maxTimeSeconds: 99,
  });
  assert.equal(resolved.id, DEFAULT_PROFILE_ID);
  assert.equal(resolved.windowPreference, 100);
  assert.equal(resolved.latePreference, 0);
  assert.equal(resolved.spreadPreference, 50);
  assert.equal(resolved.maxHour, 17);
  assert.equal(resolved.maxTimeSeconds, 50);
});
