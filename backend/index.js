const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
require('dotenv').config();
const pool = require('./db');
const { restoreMiddleware } = require('./common/restore-state');

const app = express();
const PORT = Number(process.env.PORT) || 5000;

// Middleware
app.use(cors());
app.use(restoreMiddleware);
app.use('/api/auth/settings/restore/json', express.json({ limit: '100mb' }));
app.use(express.json());

// Log all incoming requests for debugging
app.use((req, res, next) => {
  try {
    console.log('[HTTP]', req.method, req.originalUrl || req.url)
  } catch {
    // ignore
  }
  next()
})

// Trasy
app.use('/api', require('./routes/auth'));
app.use('/api/auth', require('./routes/admin-settings'));
app.use('/api', require('./routes/zajecia'));
app.use('/api', require('./routes/wykladowca'));
app.use('/api', require('./routes/uzytkownicy'));
app.use('/api', require('./routes/student'));
app.use('/api', require('./routes/przedmiot'));
app.use('/api', require('./routes/grupa'));
app.use('/api/plan/', require('./routes/plan'));
app.use('/api', require('./routes/availability'));
app.use('/api', require('./routes/sala'));
app.use('/api', require('./routes/sale'))
app.use('/api', require('./routes/slots'))
app.use('/api', require('./routes/planista'));
// (routes/sale.js is obsolete; sala.js is the single CRUD source for rooms)
// app.use('/api', require('./routes/sale'));
app.get('/', (req, res) => {
    res.json({ message: 'Backend dzia�a!' });
});

// 404 dla nieznanych tras
app.use((req, res) => {
  res.status(404).json({ message: 'Nie znaleziono zasobu' });
});

// Obsługa błędów parsowania JSON
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Treść żądania przekracza dozwolony limit.' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ message: 'Nieprawidłowy format JSON' });
  }
  next(err);
});

// Globalny error handler
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ message: 'Wewnętrzny błąd serwera' });
});

const startServer = async () => {
  try {
    const sessionMigrationPath = path.join(__dirname, 'db', 'migrations', 'add_planner_sessions.sql');
    const sessionMigration = await fs.promises.readFile(sessionMigrationPath, 'utf8');
    await pool.query(sessionMigration);
    const settingsMigrationPath = path.join(__dirname, 'db', 'migrations', 'add_system_settings.sql');
    const settingsMigration = await fs.promises.readFile(settingsMigrationPath, 'utf8');
    await pool.query(settingsMigration);
    app.listen(PORT, () => {
      console.log(`Serwer działa na porcie ${PORT}`);
    });
  } catch (err) {
    console.error(
      'Nie można przygotować wymaganych tabel. Sprawdź dostęp do bazy i migracje backend/db/migrations:',
      err
    );
    await pool.end();
    process.exitCode = 1;
  }
};

startServer();
