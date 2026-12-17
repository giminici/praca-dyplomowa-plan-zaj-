// Wspólne middleware bezpieczeństwa dla backendu.
// Brak zależności od zewnętrznych bibliotek (poza cors obsługiwanym w index.js).

const securityHeaders = (req, res, next) => {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('Cache-Control', 'no-store');
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (req.secure || forwardedProto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
};

const parseAllowedOrigins = (value = process.env.CORS_ORIGIN) => String(value || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const createCorsOriginHandler = (allowedOrigins = parseAllowedOrigins()) => (origin, callback) => {
  if (!origin) {
    callback(null, true);
    return;
  }
  if (String(process.env.CORS_ALLOW_ALL || '').toLowerCase() === 'true') {
    callback(null, true);
    return;
  }
  if (allowedOrigins.length > 0) {
    callback(null, allowedOrigins.includes(origin));
    return;
  }
  const isLocalDevOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  callback(null, isLocalDevOrigin);
};

const createLoginRateLimiter = ({
  maxAttempts = Number(process.env.LOGIN_MAX_ATTEMPTS) || 5,
  windowMs = Number(process.env.LOGIN_WINDOW_MINUTES) * 60 * 1000 || 15 * 60 * 1000,
  blockMs = Number(process.env.LOGIN_BLOCK_MINUTES) * 60 * 1000 || 15 * 60 * 1000,
} = {}) => {
  const attempts = new Map();

  const prune = (now) => {
    for (const [key, entry] of attempts.entries()) {
      if (entry.blockedUntil <= now && now - entry.firstAttempt > windowMs) {
        attempts.delete(key);
      }
    }
  };

  const getEntry = (key, now = Date.now()) => {
    const entry = attempts.get(key);
    if (!entry) return null;
    if (entry.blockedUntil > now) return entry;
    if (now - entry.firstAttempt > windowMs) {
      attempts.delete(key);
      return null;
    }
    return entry;
  };

  return {
    check(key) {
      const now = Date.now();
      const entry = getEntry(key, now);
      if (entry && entry.blockedUntil > now) {
        return {
          blocked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
        };
      }
      return { blocked: false, retryAfterSeconds: 0 };
    },
    recordFailure(key) {
      const now = Date.now();
      if (attempts.size > 5000) prune(now);
      const existing = getEntry(key, now);
      const entry = existing || { count: 0, firstAttempt: now, blockedUntil: 0 };
      entry.count += 1;
      if (entry.count >= maxAttempts) {
        entry.blockedUntil = now + blockMs;
      }
      attempts.set(key, entry);
      return this.check(key);
    },
    reset(key) {
      attempts.delete(key);
    },
    _resetAll() {
      attempts.clear();
    },
  };
};

const hashPasswordIfNeeded = async (password, bcrypt) => {
  if (password == null || password === '') return null;
  const value = String(password);
  if (/^\$2[abxy]\$/.test(value)) return value;
  return bcrypt.hash(value, 10);
};

const isBcryptHash = (value) => typeof value === 'string' && /^\$2[abxy]\$/.test(value);

module.exports = {
  securityHeaders,
  parseAllowedOrigins,
  createCorsOriginHandler,
  createLoginRateLimiter,
  hashPasswordIfNeeded,
  isBcryptHash,
};
