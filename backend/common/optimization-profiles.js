// Profile optymalizacji planu zajęć.
// Profil dostarcza zestaw wag dla kryteriów miękkich schedulera, które mogą
// zostać nadpisane przez jawne wartości przekazane w żądaniu.

const DEFAULT_PROFILE_ID = 'balanced';

const OPTIMIZATION_PROFILES = [
  {
    id: 'balanced',
    label: 'Zbalansowany',
    description: 'Równowaga między okienkami, późnymi godzinami i równomiernym rozłożeniem zajęć.',
    weights: { windowPreference: 50, latePreference: 50, spreadPreference: 50, morningPenalty: 10 },
    maxHour: 21,
    maxTimeSeconds: 8,
  },
  {
    id: 'compact',
    label: 'Zwarty (dla studentów)',
    description: 'Maksymalnie ogranicza okienka i koncentruje zajęcia w zwartych blokach.',
    weights: { windowPreference: 100, latePreference: 55, spreadPreference: 20, morningPenalty: 8 },
    maxHour: 21,
    maxTimeSeconds: 8,
  },
  {
    id: 'early',
    label: 'Wczesny',
    description: 'Preferuje zajęcia od rana i ogranicza późne godziny.',
    weights: { windowPreference: 45, latePreference: 100, spreadPreference: 40, morningPenalty: 20 },
    maxHour: 18,
    maxTimeSeconds: 8,
  },
  {
    id: 'spread',
    label: 'Rozłożony',
    description: 'Równomiernie rozkłada obciążenie między dni tygodnia.',
    weights: { windowPreference: 15, latePreference: 50, spreadPreference: 100, morningPenalty: 5 },
    maxHour: 21,
    maxTimeSeconds: 8,
  },
  {
    id: 'lecturer_friendly',
    label: 'Przyjazny wykładowcom',
    description: 'Preferuje dni i bloki dostępności wykładowców, ograniczając okienka i późne zajęcia.',
    weights: { windowPreference: 85, latePreference: 75, spreadPreference: 55, morningPenalty: 12 },
    maxHour: 21,
    maxTimeSeconds: 8,
  },
];

const clampWeight = (value, fallback) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.min(100, Math.round(numeric)));
};

const resolveOptimizationProfile = (profileId, overrides = {}) => {
  const normalizedId = String(profileId || '').trim().toLowerCase();
  const profile = OPTIMIZATION_PROFILES.find((item) => item.id === normalizedId)
    || OPTIMIZATION_PROFILES.find((item) => item.id === DEFAULT_PROFILE_ID);

  const overrideMaxHour = Number(overrides.maxHour);
  const maxHour = Number.isFinite(overrideMaxHour) && overrideMaxHour >= 8 && overrideMaxHour <= 23
    ? Math.round(overrideMaxHour)
    : profile.maxHour;

  const overrideMaxTime = Number(overrides.maxTimeSeconds);
  const maxTimeSeconds = Number.isFinite(overrideMaxTime) && overrideMaxTime > 0
    ? Math.min(Math.max(overrideMaxTime, 1), 50)
    : profile.maxTimeSeconds;

  return {
    id: profile.id,
    label: profile.label,
    description: profile.description,
    windowPreference: clampWeight(overrides.windowPreference, profile.weights.windowPreference),
    latePreference: clampWeight(overrides.latePreference, profile.weights.latePreference),
    spreadPreference: clampWeight(overrides.spreadPreference, profile.weights.spreadPreference),
    morningPenalty: profile.weights.morningPenalty,
    maxHour,
    maxTimeSeconds,
  };
};

const getOptimizationProfiles = () => OPTIMIZATION_PROFILES.map((profile) => ({
  ...profile,
  weights: { ...profile.weights },
}));

module.exports = {
  DEFAULT_PROFILE_ID,
  OPTIMIZATION_PROFILES,
  getOptimizationProfiles,
  resolveOptimizationProfile,
};
