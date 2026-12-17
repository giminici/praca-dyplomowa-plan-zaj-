const express = require('express');
const router = express.Router();
const pool = require('../db');
const bcrypt = require('bcrypt');
const { randomUUID } = require('crypto');
const {
  getSessionCookieName,
  getSessionToken,
  isTabSessionRequest,
} = require('../common/session-token');
const { createLoginRateLimiter, isBcryptHash } = require('../middleware/security');

const sessionCookieMaxAgeSeconds = 7 * 24 * 60 * 60;
const defaultSessionTimeoutMinutes = 60;
const loginRateLimiter = createLoginRateLimiter();
// Stały hash używany przy nieistniejącym koncie lub starym haśle jawnym, aby
// ograniczyć wyciek informacji o koncie na podstawie czasu odpowiedzi.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);
const getLoginRateLimitKey = (req, username) => `${req.ip || req.socket?.remoteAddress || 'unknown'}|${String(username || '').toLowerCase().trim()}`;

const respondToSessionStorageError = (res, err) => {
  if (err.code !== '42P01') return false;
  res.status(503).json({
    message: 'Brakuje tabeli planner_sessions. Zastosuj migrację backend/db/migrations/add_planner_sessions.sql do bazy produkcyjnej.',
  });
  return true;
};

const isSecureRequest = (req) => req.secure
  || String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase() === 'https';
const setSessionCookie = (req, res, token) => {
  const cookieName = getSessionCookieName(req);
  if (!cookieName) return;
  const secure = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${cookieName}=${token}; Max-Age=${sessionCookieMaxAgeSeconds}; Path=/api/auth; HttpOnly; SameSite=Lax${secure}`
  );
};
const clearSessionCookie = (req, res) => {
  const cookieName = getSessionCookieName(req);
  if (!cookieName) return;
  const secure = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${cookieName}=; Max-Age=0; Path=/api/auth; HttpOnly; SameSite=Lax${secure}`
  );
};

const normalizeUserPayload = (userRecord) => {
  const userPayload = { ...userRecord };
  delete userPayload.haslo;
  const role = String(userPayload.rola ?? userPayload.role ?? '').trim().toLowerCase();
  userPayload.permissions = role !== 'student' && Array.isArray(userRecord.permissions)
    ? [...new Set(userRecord.permissions)]
    : [];

  if (userPayload.rola?.toString?.().toLowerCase?.() === 'wykladowca') {
    if (!userPayload.idwykladowca) {
      return null;
    }
    userPayload.id = userPayload.idwykladowca;
  }

  if (userPayload.rola?.toString?.().toLowerCase?.() === 'student') {
    if (userPayload.idstudent) {
      userPayload.uzytkownicy_id = userPayload.id;
      userPayload.id = userPayload.idstudent;
      if (userPayload.nr_albumu != null) {
        userPayload.indexNumber = userPayload.nr_albumu?.toString?.();
      }
    } else {
      userPayload.uzytkownicy_id = userPayload.id;
    }
  }

  if (userPayload.nr_albumu != null && !userPayload.indexNumber) {
    userPayload.indexNumber = userPayload.nr_albumu?.toString?.();
  }
  return userPayload;
};

const createLoginSession = async (userId, sessionToken) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const settingsResult = await client.query(
      'SELECT session_timeout_minutes FROM system_settings WHERE id = 1'
    );
    const sessionTimeoutMinutes = Number(settingsResult.rows[0]?.session_timeout_minutes)
      || defaultSessionTimeoutMinutes;
    await client.query(
      `DELETE FROM planner_sessions
       WHERE last_seen_at < NOW() - ($1 * INTERVAL '1 minute')`,
      [sessionTimeoutMinutes]
    );

    await client.query(
      `INSERT INTO planner_sessions (user_id, session_token, last_seen_at)
       VALUES ($1, $2, NOW())`,
      [userId, sessionToken]
    );
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error('Auth session rollback error:', rollbackErr);
    }
    throw err;
  } finally {
    client.release();
  }
};

router.post('/auth/login', async (req, res) => {
  try {
    const {
      username: rawUsername,
      password: rawPassword,
      login: rawLogin,
      haslo: rawHaslo,
    } = req.body || {};

    const username = rawUsername || rawLogin;
    const password = rawPassword || rawHaslo;

    if (!username || !password) {
      return res.status(400).json({ message: 'Wszystkie pola są wymagane' });
    }
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 150 || password.length > 500) {
      return res.status(400).json({ message: 'Nieprawidłowy format danych logowania' });
    }
    if (isTabSessionRequest(req) && !getSessionCookieName(req)) {
      return res.status(400).json({ message: 'Nieprawidłowy identyfikator okna przeglądarki.' });
    }

    const rateLimitKey = getLoginRateLimitKey(req, username);
    const limitState = loginRateLimiter.check(rateLimitKey);
    if (limitState.blocked) {
      res.setHeader('Retry-After', String(limitState.retryAfterSeconds));
      return res.status(429).json({ message: 'Zbyt wiele nieudanych prób logowania. Spróbuj ponownie później.' });
    }

    const query = `SELECT u.id, u.id AS uzytkownicy_id, u.rola, u.login, u.haslo, w.idwykladowca, s.idstudent, s.nr_albumu,
                          COALESCE(rp.permissions, ARRAY[]::TEXT[]) AS permissions
                   FROM uzytkownicy u
                   LEFT JOIN wykladowca w ON w.uzytkownicy_id = u.id
                   LEFT JOIN student s ON s.uzytkownicy_id = u.id
                   LEFT JOIN role_permissions rp ON LOWER(rp.rola) = LOWER(u.rola)
                   WHERE u.login = $1`;

    const result = await pool.query(query, [username]);

    if (result.rows.length === 0) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      const failureState = loginRateLimiter.recordFailure(rateLimitKey);
      if (failureState.blocked) {
        res.setHeader('Retry-After', String(failureState.retryAfterSeconds));
        return res.status(429).json({ message: 'Zbyt wiele nieudanych prób logowania. Spróbuj ponownie później.' });
      }
      return res.status(401).json({ message: 'Nieprawidłowy login lub hasło' });
    }

    const userRecord = result.rows[0];
    const storedPassword = userRecord.haslo;
    const isHashedPassword = isBcryptHash(storedPassword);

    let passwordMatch = false;
    if (isHashedPassword) {
      passwordMatch = await bcrypt.compare(password, storedPassword);
    } else {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      passwordMatch = typeof storedPassword === 'string' && storedPassword !== '' && password === storedPassword;
    }

    if (!passwordMatch) {
      const failureState = loginRateLimiter.recordFailure(rateLimitKey);
      if (failureState.blocked) {
        res.setHeader('Retry-After', String(failureState.retryAfterSeconds));
        return res.status(429).json({ message: 'Zbyt wiele nieudanych prób logowania. Spróbuj ponownie później.' });
      }
      return res.status(401).json({ message: 'Nieprawidłowy login lub hasło' });
    }

    loginRateLimiter.reset(rateLimitKey);

    if (!isHashedPassword && typeof storedPassword === 'string' && storedPassword !== '') {
      try {
        const newHash = await bcrypt.hash(password, 10)
        await pool.query('UPDATE uzytkownicy SET haslo = $1 WHERE id = $2', [newHash, userRecord.id])
      } catch (hashErr) {
        console.error('Failed to update legacy password hash for user', userRecord.login, hashErr)
      }
    }

    if (userRecord.rola?.toString?.().toLowerCase?.() === 'student' && !userRecord.idstudent) {
      const studentRes = await pool.query(
        'SELECT idstudent, nr_albumu FROM student WHERE uzytkownicy_id = $1 LIMIT 1',
        [userRecord.id]
      );
      if (studentRes.rows.length > 0) {
        userRecord.idstudent = studentRes.rows[0].idstudent;
        userRecord.nr_albumu = studentRes.rows[0].nr_albumu;
      }
    }

    const userPayload = normalizeUserPayload(userRecord);
    if (!userPayload) {
      console.error('Lecturer login returned no idwykladowca for user', userRecord.login);
      return res.status(500).json({ message: 'Konto wykładowcy nie ma powiązanego rekordu wykładowcy' });
    }

    const sessionToken = randomUUID();
    await createLoginSession(userRecord.id, sessionToken);

    setSessionCookie(req, res, sessionToken);
    return res.json({ user: userPayload });
  } catch (err) {
    console.error('Auth login error:', err);
    if (respondToSessionStorageError(res, err)) return;
    if (err.code === '28P01') {
      return res.status(500).json({ message: 'Błąd uwierzytelniania bazy danych. Sprawdź backend/.env.' });
    }
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND') {
      return res.status(500).json({ message: 'Nie można połączyć z serwerem bazy danych. Sprawdź backend/.env.' });
    }
    res.status(500).json({ message: 'Błąd serwera podczas logowania' });
  }
});

router.get('/auth/session', async (req, res) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    if (!isTabSessionRequest(req)) clearSessionCookie(req, res);
    return res.status(401).json({ message: 'Brak aktywnej sesji.' });
  }

  try {
    const sessionResult = await pool.query(
      `UPDATE planner_sessions
       SET last_seen_at = NOW()
       WHERE session_token = $1
         AND last_seen_at >= NOW() - (
           COALESCE((SELECT session_timeout_minutes FROM system_settings WHERE id = 1), $2)
           * INTERVAL '1 minute'
         )
       RETURNING user_id`,
      [sessionToken, defaultSessionTimeoutMinutes]
    );
    if (sessionResult.rows.length === 0) {
      clearSessionCookie(req, res);
      return res.status(401).json({ message: 'Sesja wygasła.' });
    }

    const userResult = await pool.query(
      `SELECT u.id, u.id AS uzytkownicy_id, u.rola, u.login,
             w.idwykladowca, s.idstudent, s.nr_albumu,
             COALESCE(rp.permissions, ARRAY[]::TEXT[]) AS permissions
       FROM uzytkownicy u
       LEFT JOIN wykladowca w ON w.uzytkownicy_id = u.id
       LEFT JOIN student s ON s.uzytkownicy_id = u.id
      LEFT JOIN role_permissions rp ON LOWER(rp.rola) = LOWER(u.rola)
       WHERE u.id = $1`,
      [sessionResult.rows[0].user_id]
    );
    if (userResult.rows.length === 0) {
      clearSessionCookie(req, res);
      return res.status(401).json({ message: 'Nie znaleziono użytkownika sesji.' });
    }

    const userPayload = normalizeUserPayload(userResult.rows[0]);
    if (!userPayload) {
      clearSessionCookie(req, res);
      return res.status(401).json({ message: 'Konto wykładowcy nie ma powiązanego rekordu wykładowcy.' });
    }
    if (!isTabSessionRequest(req)) setSessionCookie(req, res, sessionToken);
    return res.json({ user: userPayload });
  } catch (err) {
    console.error('Session restore error:', err);
    if (respondToSessionStorageError(res, err)) return;
    return res.status(500).json({ message: 'Nie udało się odtworzyć sesji.' });
  }
});

router.post('/auth/session/heartbeat', async (req, res) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    return res.status(401).json({ message: 'Brak aktywnej sesji.' });
  }

  try {
    const result = await pool.query(
      `UPDATE planner_sessions
       SET last_seen_at = NOW()
       WHERE session_token = $1
         AND last_seen_at >= NOW() - (
           COALESCE((SELECT session_timeout_minutes FROM system_settings WHERE id = 1), $2)
           * INTERVAL '1 minute'
         )
       RETURNING user_id`,
      [sessionToken, defaultSessionTimeoutMinutes]
    );

    if (result.rows.length === 0) {
      clearSessionCookie(req, res);
      return res.status(409).json({ message: 'Sesja wygasła.' });
    }

    if (!isTabSessionRequest(req)) setSessionCookie(req, res, sessionToken);
    res.json({ ok: true });
  } catch (err) {
    console.error('Session heartbeat error:', err);
    if (respondToSessionStorageError(res, err)) return;
    res.status(500).json({ message: 'Nie udało się odświeżyć sesji.' });
  }
});

router.post('/auth/session/release', async (req, res) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    if (!isTabSessionRequest(req)) clearSessionCookie(req, res);
    return res.json({ ok: true });
  }

  try {
    await pool.query(
      'DELETE FROM planner_sessions WHERE session_token = $1',
      [sessionToken]
    );
    if (!isTabSessionRequest(req)) clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (err) {
    console.error('Session release error:', err);
    if (respondToSessionStorageError(res, err)) return;
    res.status(500).json({ message: 'Nie udało się zakończyć sesji.' });
  }
});

module.exports = router;
module.exports.loginRateLimiter = loginRateLimiter;
