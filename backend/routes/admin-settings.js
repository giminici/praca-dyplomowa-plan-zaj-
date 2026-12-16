const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pool = require('../db');
const bcrypt = require('bcrypt');
const { Buffer } = require('node:buffer');
const { spawnPgDump } = require('../common/postgres-cli');
const {
  beginRestore,
  endRestore,
} = require('../common/restore-state');
const {
  createPgDumpFile,
  restoreJsonBackup,
  restoreSqlFile,
  validateSqlBackup,
  writeRequestToFile,
} = require('../common/backup-restore');
const { getSessionToken } = require('../common/session-token');
const { parsePlanKey } = require('../common/current-plan-selections');
const { normalizePlanSpecialization } = require('../common/manual-plan-specialization');
const { isValidDateOnly } = require('../common/api-contracts');
const {
  comparePlanEntries,
  getVariantEntries,
  getVariantKeys,
} = require('../common/plan-version-diff');

const router = express.Router();
const reportSelectSql = `SELECT p.id_plan, r.id_raport, r.zawartosc
                         FROM plan p
                         JOIN raport r ON r.plan_id_fk = p.id_plan
                         ORDER BY p.data_utworzenia DESC, p.id_plan DESC`;

const parseReport = (value) => {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const normalizeManagedRole = (value) => {
  const role = String(value || '').trim().toLocaleLowerCase('pl-PL');
  if (role === 'admin') return 'administrator';
  if (role === 'pracownik_dziekanatu' || role === 'pracownik-dziekanatu') {
    return 'pracownik dziekanatu';
  }
  return [
    'administrator',
    'planista',
    'student',
    'wykladowca',
    'dyrektor',
    'pracownik dziekanatu',
  ].includes(role) ? role : '';
};

const managedPermissions = new Set([
  'users',
  'students',
  'lecturers',
  'subjects',
  'classes',
  'rooms',
  'groups',
  'reports',
]);

const normalizePermissions = (value) => (
  Array.isArray(value)
    ? [...new Set(value.filter((permission) => managedPermissions.has(permission)))]
    : []
);

const createRouteError = (status, message) => Object.assign(new Error(message), { status });
const restoreConfirmation = 'PRZYWRÓĆ';
const createTemporaryDirectory = () => fs.promises.mkdtemp(path.join(os.tmpdir(), 'plan-zajec-restore-'));
const removeTemporaryDirectory = async (directory) => {
  try {
    await fs.promises.rm(directory, { recursive: true, force: true });
  } catch (error) {
    console.error('Nie udało się usunąć tymczasowych plików przywracania:', error);
  }
};

const sendSafetyBackup = (res, directory, filePath) => {
  const filename = `plan-zajec-przed-przywracaniem-${new Date().toISOString().slice(0, 10)}.sql`;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    removeTemporaryDirectory(directory);
  };
  const stream = fs.createReadStream(filePath);
  res.setHeader('Content-Type', 'application/sql; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.once('finish', cleanup);
  res.once('close', cleanup);
  stream.once('error', (error) => {
    console.error('Nie udało się przesłać kopii sprzed przywracania:', error);
    if (!res.headersSent) {
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Disposition');
      res.removeHeader('X-Content-Type-Options');
      res.status(500).json({ error: 'Nie udało się pobrać kopii bezpieczeństwa sprzed przywracania.' });
    } else {
      res.destroy();
    }
    cleanup();
  });
  stream.pipe(res);
};

const restoreWithSafetyBackup = async (req, res, directory, restore) => {
  let restoreStarted = false;
  try {
    restoreStarted = await beginRestore();
    if (!restoreStarted) {
      await removeTemporaryDirectory(directory);
      return res.status(409).json({ error: 'Inne przywracanie danych jest już uruchomione.' });
    }

    const safetyBackupPath = path.join(directory, 'before-restore.sql');
    await createPgDumpFile(safetyBackupPath);
    await restore();
    endRestore();
    restoreStarted = false;
    return sendSafetyBackup(res, directory, safetyBackupPath);
  } catch (error) {
    if (restoreStarted) endRestore();
    await removeTemporaryDirectory(directory);
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Nie udało się przywrócić kopii danych:', error);
    return res.status(500).json({ error: 'Nie udało się wykonać przywracania. Bieżące dane pozostały bez zmian.' });
  }
};
const getPublicationScopeKey = (selection) => [
  String(selection?.semester || ''),
  String(selection?.studyMode || '').toUpperCase(),
  normalizePlanSpecialization(selection?.specialization),
].join('|');

const getPublishedSelections = (rows) => {
  const selectionsByScope = new Map();
  rows.forEach((row) => {
    const report = parseReport(row.zawartosc);
    const publishedSelections = Array.isArray(report?.metadata?.publishedSelections)
      ? report.metadata.publishedSelections
      : [];
    publishedSelections.forEach((selection) => {
      if (!selection || typeof selection !== 'object') return;
      const key = getPublicationScopeKey(selection);
      if (!selectionsByScope.has(key)) selectionsByScope.set(key, selection);
    });
  });
  return [...selectionsByScope.values()];
};

const updatePublishedSelections = async (client, scopes, targetSelection = null) => {
  const result = await client.query(`${reportSelectSql} FOR UPDATE OF r`);
  const targetReport = targetSelection
    ? result.rows.find((row) => Number(row.id_plan) === Number(targetSelection.planId)
      && parseReport(row.zawartosc)?.results?.[targetSelection.planKey])
    : null;

  if (targetSelection && !targetReport) {
    const error = new Error('Nie znaleziono wybranego wariantu planu.');
    error.status = 404;
    throw error;
  }

  const scopeKeys = new Set(scopes.map(getPublicationScopeKey));
  const updatedRows = [];
  for (const row of result.rows) {
    const report = parseReport(row.zawartosc);
    if (!report || typeof report !== 'object') {
      updatedRows.push(row);
      continue;
    }
    const oldSelections = Array.isArray(report.metadata?.publishedSelections)
      ? report.metadata.publishedSelections
      : [];
    const filteredSelections = oldSelections.filter((selection) => !scopeKeys.has(getPublicationScopeKey(selection)));
    const isTarget = targetReport && Number(row.id_raport) === Number(targetReport.id_raport);
    const selections = isTarget ? [...filteredSelections, ...targetSelection.selections] : filteredSelections;
    if (!isTarget && selections.length === oldSelections.length) {
      updatedRows.push(row);
      continue;
    }

    report.metadata = {
      ...(report.metadata || {}),
      publishedSelections: selections,
    };
    await client.query(
      'UPDATE raport SET zawartosc = $1 WHERE id_raport = $2',
      [JSON.stringify(report), row.id_raport]
    );
    updatedRows.push({ ...row, zawartosc: report });
  }

  return getPublishedSelections(updatedRows);
};

const requireAdministrator = async (req, res, next) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    return res.status(401).json({ error: 'Wymagane jest zalogowanie administratora.' });
  }

  try {
    const result = await pool.query(
      `SELECT u.id AS user_id, u.rola
       FROM planner_sessions ps
       JOIN uzytkownicy u ON u.id = ps.user_id
       WHERE ps.session_token = $1
         AND ps.last_seen_at >= NOW() - (
           COALESCE((SELECT session_timeout_minutes FROM system_settings WHERE id = 1), 60)
           * INTERVAL '1 minute'
         )`,
      [sessionToken]
    );
    const role = result.rows[0]?.rola?.toString().trim().toLowerCase();
    if (!role) {
      return res.status(401).json({ error: 'Sesja wygasła. Zaloguj się ponownie.' });
    }
    if (!['admin', 'administrator'].includes(role)) {
      return res.status(403).json({ error: 'Tylko administrator może zmieniać ustawienia systemu.' });
    }
    req.adminUserId = Number(result.rows[0].user_id);
    next();
  } catch (error) {
    next(error);
  }
};

const requirePermission = (permission) => async (req, res, next) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    return res.status(401).json({ error: 'Wymagane jest zalogowanie.' });
  }
  try {
    const result = await pool.query(
      `SELECT u.id AS user_id, u.rola,
              COALESCE(rp.permissions, ARRAY[]::TEXT[]) AS permissions
       FROM planner_sessions ps
       JOIN uzytkownicy u ON u.id = ps.user_id
       LEFT JOIN role_permissions rp ON LOWER(rp.rola) = LOWER(u.rola)
       WHERE ps.session_token = $1
         AND ps.last_seen_at >= NOW() - (
           COALESCE((SELECT session_timeout_minutes FROM system_settings WHERE id = 1), 60)
           * INTERVAL '1 minute'
         )`,
      [sessionToken]
    );
    const account = result.rows[0];
    if (!account) {
      return res.status(401).json({ error: 'Sesja wygasła. Zaloguj się ponownie.' });
    }
    const role = String(account.rola || '').trim().toLowerCase();
    const permissions = normalizePermissions(account.permissions);
    if (!['admin', 'administrator'].includes(role) && !permissions.includes(permission)) {
      return res.status(403).json({ error: 'Nie masz uprawnienia do tej sekcji.' });
    }
    req.adminUserId = Number(account.user_id);
    next();
  } catch (error) {
    next(error);
  }
};

const requireAuthenticatedSession = async (req, res, next) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    return res.status(401).json({ error: 'Wymagane jest zalogowanie.' });
  }
  try {
    const result = await pool.query(
      `SELECT u.id AS user_id, u.rola
       FROM planner_sessions ps
       JOIN uzytkownicy u ON u.id = ps.user_id
       WHERE ps.session_token = $1
         AND ps.last_seen_at >= NOW() - (
           COALESCE((SELECT session_timeout_minutes FROM system_settings WHERE id = 1), 60)
           * INTERVAL '1 minute'
         )`,
      [sessionToken]
    );
    const account = result.rows[0];
    if (!account) {
      return res.status(401).json({ error: 'Sesja wygasła. Zaloguj się ponownie.' });
    }
    req.sessionUserId = Number(account.user_id);
    req.sessionRole = String(account.rola || '').trim().toLowerCase();
    next();
  } catch (error) {
    next(error);
  }
};

const requirePlanReviewAccess = (allowedRoles) => async (req, res, next) => {
  const sessionToken = getSessionToken(req);
  if (!sessionToken) {
    return res.status(401).json({ error: 'Wymagane jest zalogowanie.' });
  }
  try {
    const result = await pool.query(
      `SELECT u.id AS user_id, u.rola
       FROM planner_sessions ps
       JOIN uzytkownicy u ON u.id = ps.user_id
       WHERE ps.session_token = $1
         AND ps.last_seen_at >= NOW() - (
           COALESCE((SELECT session_timeout_minutes FROM system_settings WHERE id = 1), 60)
           * INTERVAL '1 minute'
         )`,
      [sessionToken]
    );
    const account = result.rows[0];
    if (!account) {
      return res.status(401).json({ error: 'Sesja wygasła. Zaloguj się ponownie.' });
    }
    const role = String(account.rola || '').trim().toLowerCase();
    if (!allowedRoles.includes(role)) {
      return res.status(403).json({ error: 'Nie masz uprawnień do odczytu lub zmiany decyzji harmonogramu.' });
    }
    req.reviewUserId = Number(account.user_id);
    req.reviewRole = role;
    next();
  } catch (error) {
    next(error);
  }
};

router.get('/settings', requireAdministrator, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT academic_year,
              academic_year_start::text AS academic_year_start,
              academic_year_end::text AS academic_year_end,
              session_timeout_minutes
       FROM system_settings
       WHERE id = 1`
    );
    const settings = result.rows[0];
    res.json({
      academicYear: settings?.academic_year || '',
      academicYearStart: settings?.academic_year_start || '',
      academicYearEnd: settings?.academic_year_end || '',
      sessionTimeoutMinutes: Number(settings?.session_timeout_minutes) || 60,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/settings/backup', requireAdministrator, async (req, res, next) => {
  try {
    const tableResult = await pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_type = 'BASE TABLE'
         AND table_name <> 'planner_sessions'
       ORDER BY table_name`
    );
    const tables = {};
    for (const { table_name: tableName } of tableResult.rows) {
      const quotedTableName = `"${String(tableName).replace(/"/g, '""')}"`;
      const columnResult = await pool.query(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1
         ORDER BY ordinal_position`,
        [tableName]
      );
      const selectedColumns = columnResult.rows.map(({ column_name: columnName, data_type: dataType }) => {
        const quotedColumnName = `"${String(columnName).replace(/"/g, '""')}"`;
        return dataType === 'date'
          ? `${quotedColumnName}::text AS ${quotedColumnName}`
          : quotedColumnName;
      });
      const result = await pool.query(
        `SELECT ${selectedColumns.join(', ')} FROM public.${quotedTableName}`
      );
      tables[tableName] = result.rows.map((row) => Object.fromEntries(
        Object.entries(row).filter(([columnName]) => (
          !/(password|haslo|token|secret)/i.test(columnName)
        ))
      ));
    }

    res.setHeader('Content-Disposition', `attachment; filename="plan-zajec-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json({
      format: 'plan-zajec-json-backup-v1',
      createdAt: new Date().toISOString(),
      tables,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/settings/backup/sql', requireAdministrator, (req, res) => {
  const filename = `plan-zajec-backup-${new Date().toISOString().slice(0, 10)}.sql`;
  const dump = spawnPgDump([
    '--format=plain',
    '--no-owner',
    '--no-acl',
    '--exclude-table-data=planner_sessions',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let finished = false;

  const setDownloadHeaders = () => {
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
  };
  const failDump = () => {
    if (finished) return;
    finished = true;
    if (!res.headersSent) {
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Disposition');
      res.removeHeader('X-Content-Type-Options');
      res.status(500).json({ error: 'Nie udało się wygenerować kopii SQL. Sprawdź dostępność pg_dump i połączenie z bazą.' });
    } else {
      res.destroy();
    }
  };

  setDownloadHeaders();
  dump.stdout.pipe(res, { end: false });
  dump.stderr.resume();
  dump.on('error', (error) => {
    console.error('Nie udało się uruchomić pg_dump:', error);
    failDump();
  });
  dump.on('close', (code, signal) => {
    if (finished) return;
    if (code !== 0) {
      console.error(`pg_dump zakończył się błędem (kod ${code}, sygnał ${signal || 'brak'}).`);
      failDump();
      return;
    }
    finished = true;
    res.end();
  });
  res.on('close', () => {
    if (!res.writableEnded && !dump.killed) dump.kill();
  });
});

router.post('/settings/restore/sql', requireAdministrator, async (req, res) => {
  const confirmation = Buffer.from(req.get('X-Restore-Confirmation') || '', 'base64').toString('utf8');
  if (confirmation !== restoreConfirmation) {
    req.resume();
    return res.status(400).json({ error: `Wpisz ${restoreConfirmation}, aby potwierdzić przywrócenie.` });
  }
  if (!req.is('application/sql')) {
    req.resume();
    return res.status(415).json({ error: 'Prześlij plik kopii w formacie SQL.' });
  }

  let directory;
  try {
    directory = await createTemporaryDirectory();
    const uploadedPath = path.join(directory, 'uploaded.sql');
    const restorePath = path.join(directory, 'restore.sql');
    const size = await writeRequestToFile(req, uploadedPath);
    await validateSqlBackup(uploadedPath, size);
    return restoreWithSafetyBackup(req, res, directory, () => restoreSqlFile(uploadedPath, restorePath));
  } catch (error) {
    if (directory) await removeTemporaryDirectory(directory);
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Nie udało się przygotować przesłanego pliku SQL:', error);
    return res.status(500).json({ error: 'Nie udało się przygotować pliku SQL do przywrócenia.' });
  }
});

router.post('/settings/restore/json', requireAdministrator, async (req, res) => {
  if (req.body?.confirmation !== restoreConfirmation) {
    return res.status(400).json({ error: `Wpisz ${restoreConfirmation}, aby potwierdzić przywrócenie.` });
  }

  let directory;
  try {
    directory = await createTemporaryDirectory();
    return restoreWithSafetyBackup(req, res, directory, () => restoreJsonBackup(pool, req.body.backup));
  } catch (error) {
    if (directory) await removeTemporaryDirectory(directory);
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Nie udało się przygotować archiwum JSON do przywrócenia:', error);
    return res.status(500).json({ error: 'Nie udało się przygotować archiwum JSON do przywrócenia.' });
  }
});

router.put('/settings', requireAdministrator, async (req, res, next) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const academicYear = typeof body.academicYear === 'string'
    ? body.academicYear.trim()
    : '';
  const academicYearStart = typeof body.academicYearStart === 'string' ? body.academicYearStart.trim() : '';
  const academicYearEnd = typeof body.academicYearEnd === 'string' ? body.academicYearEnd.trim() : '';
  const sessionTimeoutMinutes = Number(body.sessionTimeoutMinutes);

  const academicYearMatch = /^(\d{4})\/(\d{4})$/.exec(academicYear);
  if (!academicYearMatch || Number(academicYearMatch[2]) !== Number(academicYearMatch[1]) + 1) {
    return res.status(400).json({ error: 'Wybierz prawidłowy rok akademicki.' });
  }
  const academicYearStartYear = Number(academicYearMatch[1]);
  const academicYearEndYear = Number(academicYearMatch[2]);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(academicYearStart)
    || !/^\d{4}-\d{2}-\d{2}$/.test(academicYearEnd)
    || !isValidDateOnly(academicYearStart)
    || !isValidDateOnly(academicYearEnd)
    || Number(academicYearStart.slice(0, 4)) !== academicYearStartYear
    || Number(academicYearEnd.slice(0, 4)) !== academicYearEndYear
    || academicYearStart >= academicYearEnd) {
    return res.status(400).json({ error: 'Podaj prawidłowy zakres dat roku akademickiego.' });
  }
  if (!Number.isInteger(sessionTimeoutMinutes) || sessionTimeoutMinutes < 1 || sessionTimeoutMinutes > 1440) {
    return res.status(400).json({ error: 'Czas bezczynności musi wynosić od 1 do 1440 minut.' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO system_settings (
         id, academic_year, semester, academic_year_start, academic_year_end,
         session_timeout_minutes, updated_at
       )
       VALUES (
         1, $1, COALESCE((SELECT semester FROM system_settings WHERE id = 1), '1'),
         $2, $3, $4, NOW()
       )
       ON CONFLICT (id) DO UPDATE
         SET academic_year = EXCLUDED.academic_year,
             academic_year_start = EXCLUDED.academic_year_start,
             academic_year_end = EXCLUDED.academic_year_end,
             session_timeout_minutes = EXCLUDED.session_timeout_minutes,
             updated_at = NOW()
       RETURNING academic_year,
                 academic_year_start::text AS academic_year_start,
                 academic_year_end::text AS academic_year_end,
                 session_timeout_minutes`,
      [academicYear, academicYearStart, academicYearEnd, sessionTimeoutMinutes]
    );
    res.json({
      academicYear: result.rows[0].academic_year,
      academicYearStart: result.rows[0].academic_year_start,
      academicYearEnd: result.rows[0].academic_year_end,
      sessionTimeoutMinutes: Number(result.rows[0].session_timeout_minutes),
    });
  } catch (error) {
    next(error);
  }
});

router.delete('/plans/bulk', requireAdministrator, async (req, res, next) => {
  const requestedPlanIds = req.body?.planIds;
  if (!Array.isArray(requestedPlanIds) || requestedPlanIds.length === 0
    || requestedPlanIds.length > 5000
    || requestedPlanIds.some((planId) => (
      !Number.isSafeInteger(planId) || planId < 1 || planId > 2147483647
    ))) {
    return res.status(400).json({ error: 'Wybierz prawidłowe plany do usunięcia (maksymalnie 5000).' });
  }
  const planIds = [...new Set(requestedPlanIds)];

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const result = await client.query(
      'DELETE FROM plan WHERE id_plan = ANY($1::int[]) RETURNING id_plan',
      [planIds]
    );
    const deletedIds = new Set(result.rows.map((row) => Number(row.id_plan)));
    if (deletedIds.size !== planIds.length) {
      throw createRouteError(
        404,
        'Jeden lub więcej zapisanych planów już nie istnieje. Nie usunięto żadnego planu.'
      );
    }

    const deletedPlanIds = planIds.filter((planId) => deletedIds.has(planId));
    await client.query('COMMIT');
    res.json({ deletedPlanIds });
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Nie udało się wycofać seryjnego usuwania planów:', rollbackError);
      }
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  } finally {
    client?.release();
  }
});

router.delete('/plans/:planId', requireAdministrator, async (req, res, next) => {
  const planId = Number(req.params.planId);
  if (!Number.isSafeInteger(planId) || planId < 1) {
    return res.status(400).json({ error: 'Nieprawidłowy identyfikator planu.' });
  }

  try {
    const result = await pool.query(
      'DELETE FROM plan WHERE id_plan = $1 RETURNING id_plan',
      [planId]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Nie znaleziono zapisanego planu.' });
    }
    res.json({ deletedPlanId: planId });
  } catch (error) {
    next(error);
  }
});

router.get('/users', requirePermission('users'), async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.login, u.rola,
              s.idstudent AS student_id,
              w.idwykladowca AS lecturer_id,
              COALESCE(rp.permissions, ARRAY[]::TEXT[]) AS permissions
       FROM uzytkownicy u
       LEFT JOIN student s ON s.uzytkownicy_id = u.id
       LEFT JOIN wykladowca w ON w.uzytkownicy_id = u.id
       LEFT JOIN role_permissions rp ON LOWER(rp.rola) = LOWER(u.rola)
       ORDER BY u.id`
    );
    res.json(result.rows.map((user) => ({
      id: user.id,
      login: user.login,
      role: user.rola,
      studentId: user.student_id,
      lecturerId: user.lecturer_id,
      permissions: normalizeManagedRole(user.rola) === 'student'
        ? []
        : normalizePermissions(user.permissions),
      isCurrentUser: Number(user.id) === Number(req.adminUserId),
    })));
  } catch (error) {
    next(error);
  }
});

router.post('/users', requirePermission('users'), async (req, res, next) => {
  const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
  const role = normalizeManagedRole(req.body?.role);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const permissions = normalizePermissions(req.body?.permissions);
  if (!login || login.length > 50) {
    return res.status(400).json({ error: 'Login jest wymagany i nie może przekraczać 50 znaków.' });
  }
  if (!['administrator', 'planista', 'dyrektor', 'pracownik dziekanatu'].includes(role)) {
    return res.status(400).json({ error: 'Nieprawidłowa rola konta.' });
  }
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Hasło musi mieć co najmniej 8 znaków i nie może przekraczać 72 bajtów UTF-8.' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      `INSERT INTO uzytkownicy (rola, login, haslo)
       VALUES ($1, $2, $3)
       RETURNING id, login, rola`,
      [role, login, passwordHash]
    );
    await pool.query(
      `INSERT INTO role_permissions (rola, permissions)
       VALUES ($1, $2)
       ON CONFLICT (rola) DO UPDATE SET permissions = EXCLUDED.permissions`,
      [role, permissions]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Ten login jest już zajęty.' });
    }
    next(error);
  }
});

router.put('/users/:userId', requirePermission('users'), async (req, res, next) => {
  const userId = Number(req.params.userId);
  const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
  const role = normalizeManagedRole(req.body?.role);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const permissions = role === 'student' ? [] : normalizePermissions(req.body?.permissions);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ error: 'Nieprawidłowy identyfikator użytkownika.' });
  }
  if (!login || login.length > 50 || !role) {
    return res.status(400).json({ error: 'Podaj prawidłowy login i rolę użytkownika.' });
  }
  if (password && (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72)) {
    return res.status(400).json({ error: 'Nowe hasło musi mieć co najmniej 8 znaków i nie może przekraczać 72 bajtów UTF-8.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const administratorLock = await client.query(
      `SELECT id
       FROM uzytkownicy
       WHERE LOWER(rola) IN ('admin', 'administrator')
       ORDER BY id
       FOR UPDATE`
    );
    const accountResult = await client.query(
      `SELECT u.id, u.login, u.rola,
              s.idstudent AS student_id,
              w.idwykladowca AS lecturer_id
       FROM uzytkownicy u
       LEFT JOIN student s ON s.uzytkownicy_id = u.id
       LEFT JOIN wykladowca w ON w.uzytkownicy_id = u.id
       WHERE u.id = $1
       FOR UPDATE OF u`,
      [userId]
    );
    const account = accountResult.rows[0];
    if (!account) throw createRouteError(404, 'Nie znaleziono konta użytkownika.');

    if (Number(req.adminUserId) === userId && role !== normalizeManagedRole(account.rola)) {
      throw createRouteError(400, 'Nie można zmienić własnej roli administratora.');
    }
    const currentRole = normalizeManagedRole(account.rola);
    if (role === 'student' && !account.student_id && role !== currentRole) {
      throw createRouteError(400, 'Aby przypisać rolę studenta, konto musi być powiązane z profilem studenta.');
    }
    if (role === 'wykladowca' && !account.lecturer_id && role !== currentRole) {
      throw createRouteError(400, 'Aby przypisać rolę wykładowcy, konto musi być powiązane z profilem wykładowcy.');
    }

    if (['admin', 'administrator'].includes(String(account.rola).toLowerCase())
      && role !== 'administrator' && administratorLock.rows.length <= 1) {
      throw createRouteError(409, 'Nie można odebrać roli ostatniemu administratorowi.');
    }

    const passwordHash = password ? await bcrypt.hash(password, 10) : null;
    const result = await client.query(
      `UPDATE uzytkownicy
       SET login = $1, rola = $2, haslo = COALESCE($3, haslo)
       WHERE id = $4
       RETURNING id, login, rola`,
      [login, role, passwordHash, userId]
    );
    if (role !== 'student') {
      await client.query(
        `INSERT INTO role_permissions (rola, permissions)
         VALUES ($1, $2)
         ON CONFLICT (rola) DO UPDATE SET permissions = EXCLUDED.permissions`,
        [role, permissions]
      );
    } else {
      await client.query('DELETE FROM role_permissions WHERE LOWER(rola) = LOWER($1)', ['student']);
    }
    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Nie udało się wycofać zmian konta:', rollbackError);
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.code === '23505') return res.status(409).json({ error: 'Ten login jest już zajęty.' });
    next(error);
  } finally {
    client.release();
  }
});

router.delete('/users/:userId', requirePermission('users'), async (req, res, next) => {
  const userId = Number(req.params.userId);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ error: 'Nieprawidłowy identyfikator użytkownika.' });
  }
  if (Number(req.adminUserId) === userId) {
    return res.status(400).json({ error: 'Nie można usunąć własnego konta.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const administratorLock = await client.query(
      `SELECT id
       FROM uzytkownicy
       WHERE LOWER(rola) IN ('admin', 'administrator')
       ORDER BY id
       FOR UPDATE`
    );
    const accountResult = await client.query(
      'SELECT id, rola FROM uzytkownicy WHERE id = $1 FOR UPDATE',
      [userId]
    );
    const account = accountResult.rows[0];
    if (!account) throw createRouteError(404, 'Nie znaleziono konta użytkownika.');

    if (['admin', 'administrator'].includes(String(account.rola).toLowerCase())
      && administratorLock.rows.length <= 1) {
      throw createRouteError(409, 'Nie można usunąć ostatniego administratora.');
    }

    await client.query('DELETE FROM planner_sessions WHERE user_id = $1', [userId]);
    await client.query('UPDATE student SET uzytkownicy_id = NULL WHERE uzytkownicy_id = $1', [userId]);
    await client.query('UPDATE wykladowca SET uzytkownicy_id = NULL WHERE uzytkownicy_id = $1', [userId]);
    await client.query('DELETE FROM uzytkownicy WHERE id = $1', [userId]);
    await client.query('COMMIT');
    res.json({ deletedUserId: userId });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Nie udało się wycofać usuwania konta:', rollbackError);
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  } finally {
    client.release();
  }
});

router.get('/published-plans', requireAdministrator, async (req, res, next) => {
  try {
    const result = await pool.query(reportSelectSql);
    res.json(getPublishedSelections(result.rows));
  } catch (error) {
    next(error);
  }
});

router.post('/published-plans', requireAdministrator, async (req, res, next) => {
  const planId = Number(req.body?.planId);
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey : '';
  if (!Number.isInteger(planId) || planId < 1 || !planKey || planKey.length > 200) {
    return res.status(400).json({ error: 'Wskaż prawidłowy wariant planu.' });
  }
  const parsedPlanKey = parsePlanKey(planKey);
  if (!parsedPlanKey.studyMode || parsedPlanKey.semesters.length === 0) {
    return res.status(400).json({ error: 'Nie można ustalić semestru lub trybu wybranego wariantu.' });
  }

  const scopes = parsedPlanKey.semesters.map((semester) => ({
    semester,
    studyMode: parsedPlanKey.studyMode,
    specialization: parsedPlanKey.specialization,
  }));
  const targetSelection = {
    planId,
    planKey,
    selections: scopes.map((scope) => ({ ...scope, planId, planKey })),
  };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const publishedSelections = await updatePublishedSelections(client, scopes, targetSelection);
    await client.query('COMMIT');
    res.json({ publishedSelections });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Nie udało się wycofać publikacji planu:', rollbackError);
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  } finally {
    client.release();
  }
});

router.delete('/published-plans', requireAdministrator, async (req, res, next) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const planKey = typeof body.planKey === 'string' ? body.planKey : '';
  let scopes;
  if (planKey && planKey.length <= 200) {
    const parsedPlanKey = parsePlanKey(planKey);
    if (!parsedPlanKey.studyMode || parsedPlanKey.semesters.length === 0) {
      return res.status(400).json({ error: 'Nie można ustalić semestru lub trybu wybranego wariantu.' });
    }
    scopes = parsedPlanKey.semesters.map((semester) => ({
      semester,
      studyMode: parsedPlanKey.studyMode,
      specialization: parsedPlanKey.specialization,
    }));
  } else {
    const semester = typeof body.semester === 'string' ? body.semester.trim() : '';
    const studyMode = typeof body.studyMode === 'string' ? body.studyMode.trim().toUpperCase() : '';
    const specialization = typeof body.specialization === 'string' ? body.specialization.trim() : '';
    if (!/^[1-8]$/.test(semester) || !['STAC', 'NSTAC'].includes(studyMode) || specialization.length > 100) {
      return res.status(400).json({ error: 'Nieprawidłowy zakres publikacji.' });
    }
    scopes = [{ semester, studyMode, specialization }];
  }
  if (scopes.some((scope) => scope.specialization.length > 100)) {
    return res.status(400).json({ error: 'Nieprawidłowy zakres publikacji.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const publishedSelections = await updatePublishedSelections(client, scopes);
    await client.query('COMMIT');
    res.json({ publishedSelections });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Nie udało się wycofać publikacji planu:', rollbackError);
    }
    next(error);
  } finally {
    client.release();
  }
});

router.get('/plan-reviews', requirePlanReviewAccess([
  'admin',
  'administrator',
  'dyrektor',
  'planista',
]), async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT pr.plan_id AS "planId", pr.plan_key AS "planKey",
              pr.status, pr.comment, pr.reviewed_at AS "reviewedAt",
              u.login AS "reviewedBy", r.zawartosc
       FROM plan_reviews pr
       JOIN raport r ON r.plan_id_fk = pr.plan_id
       LEFT JOIN uzytkownicy u ON u.id = pr.reviewed_by`
    );
    res.json(result.rows.map((review) => {
      const report = parseReport(review.zawartosc);
      return {
        planId: review.planId,
        planKey: review.planKey,
        status: review.status,
        comment: review.comment,
        reviewedAt: review.reviewedAt,
        reviewedBy: review.reviewedBy,
        manual: report?.metadata?.manual === true || report?.metadata?.manual === 'true',
      };
    }));
  } catch (error) {
    next(error);
  }
});

router.post('/plan-reviews', requirePlanReviewAccess([
  'admin',
  'administrator',
  'dyrektor',
  'planista',
]), async (req, res, next) => {
  const planId = Number(req.body?.planId);
  const planKey = typeof req.body?.planKey === 'string' ? req.body.planKey.trim() : '';
  const status = req.body?.status;
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
  const isPlanner = req.reviewRole === 'planista';
  if (!Number.isSafeInteger(planId) || planId < 1 || !planKey || planKey.length > 200) {
    return res.status(400).json({ error: 'Wskaż prawidłowy wariant harmonogramu.' });
  }
  if (isPlanner) {
    if (status !== 'pending_review') {
      return res.status(403).json({ error: 'Planista może jedynie przekazać plan do rozpatrzenia.' });
    }
  } else if (!['approved', 'revision_requested'].includes(status)) {
    return res.status(400).json({ error: 'Wybierz zatwierdzenie lub zwrot do poprawy.' });
  }
  if (status === 'revision_requested' && !comment) {
    return res.status(400).json({ error: 'Podaj uwagi przed cofnięciem harmonogramu do poprawy.' });
  }
  if (comment.length > 2000) {
    return res.status(400).json({ error: 'Uwagi nie mogą przekraczać 2000 znaków.' });
  }
  const parsedPlanKey = parsePlanKey(planKey);
  if (!parsedPlanKey.studyMode || parsedPlanKey.semesters.length === 0) {
    return res.status(400).json({ error: 'Nie można ustalić semestru lub trybu wybranego harmonogramu.' });
  }

  try {
    const planResult = await pool.query(
      'SELECT zawartosc FROM raport WHERE plan_id_fk = $1',
      [planId]
    );
    const hasPlanVariant = planResult.rows.some((row) => {
      const report = parseReport(row.zawartosc);
      return report?.results && Object.prototype.hasOwnProperty.call(report.results, planKey);
    });
    if (!hasPlanVariant) {
      return res.status(404).json({ error: 'Nie znaleziono wybranego wariantu harmonogramu.' });
    }

    // Wariant przekazany do poczekalni lub cofnięty do poprawy nie może
    // pozostać jawnie opublikowany. Publikacja wróci dopiero po zatwierdzeniu.
    if (status !== 'approved') {
      const scopes = parsedPlanKey.semesters.map((semester) => ({
        semester,
        studyMode: parsedPlanKey.studyMode,
        specialization: parsedPlanKey.specialization,
      }));
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await updatePublishedSelections(client, scopes);
        await client.query('COMMIT');
      } catch (publicationError) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('Nie udało się wycofać zmiany publikacji planu:', rollbackError);
        }
        throw publicationError;
      } finally {
        client.release();
      }
    }

    const result = await pool.query(
      `INSERT INTO plan_reviews (plan_id, plan_key, status, comment, reviewed_by, reviewed_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (plan_id, plan_key) DO UPDATE
       SET status = EXCLUDED.status,
           comment = EXCLUDED.comment,
           reviewed_by = EXCLUDED.reviewed_by,
           reviewed_at = EXCLUDED.reviewed_at
       RETURNING plan_id AS "planId", plan_key AS "planKey",
                 status, comment, reviewed_at AS "reviewedAt"`,
      [planId, planKey, status, comment, req.reviewUserId]
    );
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

router.get('/plan-reviews/history', requirePlanReviewAccess([
  'admin',
  'administrator',
  'dyrektor',
  'planista',
]), async (req, res, next) => {
  const rawPlanId = req.query?.planId;
  let planId = null;
  if (rawPlanId !== undefined && rawPlanId !== '') {
    planId = Number(rawPlanId);
    if (!Number.isSafeInteger(planId) || planId < 1) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu.' });
    }
  }
  const planKey = typeof req.query?.planKey === 'string' && req.query.planKey.trim()
    ? req.query.planKey.trim()
    : null;
  if (planKey && planKey.length > 200) {
    return res.status(400).json({ error: 'Nieprawidłowy klucz wariantu planu.' });
  }
  try {
    const result = await pool.query(
      `SELECT h.id_plan_review_history AS id,
              h.plan_id AS "planId",
              h.plan_key AS "planKey",
              h.status,
              h.comment,
              h.reviewed_at AS "reviewedAt",
              u.login AS "reviewedBy"
       FROM plan_review_history h
       LEFT JOIN uzytkownicy u ON u.id = h.reviewed_by
       WHERE ($1::int IS NULL OR h.plan_id = $1)
         AND ($2::text IS NULL OR h.plan_key = $2)
       ORDER BY h.reviewed_at DESC, h.id_plan_review_history DESC
       LIMIT 100`,
      [planId, planKey]
    );
    res.json(result.rows.map((row) => ({
      id: row.id,
      planId: row.planId,
      planKey: row.planKey,
      status: row.status,
      comment: row.comment,
      reviewedAt: row.reviewedAt,
      reviewedBy: row.reviewedBy || null,
    })));
  } catch (error) {
    next(error);
  }
});

router.get('/plan-versions', requirePlanReviewAccess([
  'admin',
  'administrator',
  'dyrektor',
  'planista',
]), async (req, res, next) => {
  const planId = Number(req.query?.planId);
  if (!Number.isSafeInteger(planId) || planId < 1) {
    return res.status(400).json({ error: 'Wskaż prawidłowy plan.' });
  }
  try {
    const result = await pool.query(
      `SELECT pv.id_plan_version AS id,
              pv.plan_id AS "planId",
              pv.version_number AS "versionNumber",
              pv.reason,
              pv.created_at AS "createdAt",
              u.login AS "createdBy",
              pv.snapshot
       FROM plan_versions pv
       LEFT JOIN uzytkownicy u ON u.id = pv.created_by
       WHERE pv.plan_id = $1
       ORDER BY pv.version_number DESC
       LIMIT 100`,
      [planId]
    );
    res.json(result.rows.map((row) => {
      const report = parseReport(row.snapshot);
      const variants = report?.results && typeof report.results === 'object'
        ? Object.keys(report.results)
        : [];
      const entryCount = variants.reduce((total, key) => {
        const variant = report.results[key];
        const entries = Array.isArray(variant) ? variant : (Array.isArray(variant?.plan) ? variant.plan : []);
        return total + entries.length;
      }, 0);
      return {
        id: row.id,
        planId: row.planId,
        versionNumber: row.versionNumber,
        reason: row.reason,
        createdAt: row.createdAt,
        createdBy: row.createdBy || null,
        variants,
        entryCount,
        manual: report?.metadata?.manual === true || report?.metadata?.manual === 'true',
      };
    }));
  } catch (error) {
    next(error);
  }
});

router.get('/plan-versions/compare', requirePlanReviewAccess([
  'admin',
  'administrator',
  'dyrektor',
  'planista',
]), async (req, res, next) => {
  const leftVersionId = Number(req.query?.leftVersionId);
  const rightVersionId = Number(req.query?.rightVersionId);
  if (!Number.isSafeInteger(leftVersionId) || leftVersionId < 1
    || !Number.isSafeInteger(rightVersionId) || rightVersionId < 1) {
    return res.status(400).json({ error: 'Wskaż dwie prawidłowe wersje planu.' });
  }
  try {
    const result = await pool.query(
      `SELECT pv.id_plan_version AS id,
              pv.plan_id AS "planId",
              pv.version_number AS "versionNumber",
              pv.reason,
              pv.created_at AS "createdAt",
              u.login AS "createdBy",
              pv.snapshot
       FROM plan_versions pv
       LEFT JOIN uzytkownicy u ON u.id = pv.created_by
       WHERE pv.id_plan_version = ANY($1::int[])`,
      [[leftVersionId, rightVersionId]]
    );
    const leftRow = result.rows.find((row) => Number(row.id) === leftVersionId);
    const rightRow = result.rows.find((row) => Number(row.id) === rightVersionId);
    if (!leftRow || !rightRow) {
      return res.status(404).json({ error: 'Nie znaleziono wybranej wersji planu.' });
    }

    const leftSnapshot = parseReport(leftRow.snapshot);
    const rightSnapshot = parseReport(rightRow.snapshot);
    let planKey = typeof req.query?.planKey === 'string' ? req.query.planKey.trim() : '';
    if (!planKey) {
      const leftKeys = new Set(getVariantKeys(leftSnapshot));
      const commonKeys = getVariantKeys(rightSnapshot).filter((key) => leftKeys.has(key));
      if (commonKeys.length !== 1) {
        return res.status(400).json({ error: 'Wskaż wariant planu do porównania.' });
      }
      [planKey] = commonKeys;
    }
    if (planKey.length > 200) {
      return res.status(400).json({ error: 'Nieprawidłowy klucz wariantu planu.' });
    }

    const leftEntries = getVariantEntries(leftSnapshot, planKey);
    const rightEntries = getVariantEntries(rightSnapshot, planKey);
    if (!leftEntries || !rightEntries) {
      return res.status(404).json({ error: 'Nie znaleziono wybranego wariantu w porównywanych wersjach.' });
    }
    const diff = comparePlanEntries(leftEntries, rightEntries);
    res.json({
      planKey,
      left: {
        id: leftRow.id,
        planId: leftRow.planId,
        versionNumber: leftRow.versionNumber,
        reason: leftRow.reason,
        createdAt: leftRow.createdAt,
        createdBy: leftRow.createdBy || null,
      },
      right: {
        id: rightRow.id,
        planId: rightRow.planId,
        versionNumber: rightRow.versionNumber,
        reason: rightRow.reason,
        createdAt: rightRow.createdAt,
        createdBy: rightRow.createdBy || null,
      },
      ...diff,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/notifications', requireAuthenticatedSession, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id_notification AS id,
              type,
              title,
              message,
              plan_id AS "planId",
              plan_key AS "planKey",
              metadata,
              is_read AS "isRead",
              created_at AS "createdAt"
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC, id_notification DESC
       LIMIT 50`,
      [req.sessionUserId]
    );
    const unreadResult = await pool.query(
      `SELECT COUNT(*)::int AS count
       FROM notifications
       WHERE user_id = $1 AND is_read = FALSE`,
      [req.sessionUserId]
    );
    res.json({
      notifications: result.rows.map((row) => ({
        ...row,
        metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
        isRead: Boolean(row.isRead),
      })),
      unreadCount: Number(unreadResult.rows[0]?.count) || 0,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/notifications/read-all', requireAuthenticatedSession, async (req, res, next) => {
  try {
    const result = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE user_id = $1 AND is_read = FALSE`,
      [req.sessionUserId]
    );
    res.json({ updated: Number(result.rowCount) || 0 });
  } catch (error) {
    next(error);
  }
});

router.post('/notifications/:id/read', requireAuthenticatedSession, async (req, res, next) => {
  const notificationId = Number(req.params.id);
  if (!Number.isSafeInteger(notificationId) || notificationId < 1) {
    return res.status(400).json({ error: 'Nieprawidłowy identyfikator powiadomienia.' });
  }
  try {
    const result = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE id_notification = $1 AND user_id = $2
       RETURNING id_notification AS id,
                 type,
                 title,
                 message,
                 plan_id AS "planId",
                 plan_key AS "planKey",
                 metadata,
                 is_read AS "isRead",
                 created_at AS "createdAt"`,
      [notificationId, req.sessionUserId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Nie znaleziono powiadomienia.' });
    }
    const row = result.rows[0];
    res.json({
      ...row,
      metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
      isRead: Boolean(row.isRead),
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
module.exports.requireAdministrator = requireAdministrator;
