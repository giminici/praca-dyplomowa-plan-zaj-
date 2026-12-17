// Integracje zewnętrzne: status konfiguracji oraz eksport/import danych planu.
const express = require('express');
const pool = require('../db');
const { buildPlanCsv, buildPlanIcs } = require('../common/plan-export');
const { parseReport } = require('../common/scenario-compare');

const router = express.Router();

const getIntegrationStatus = () => ({
  calendar: {
    enabled: true,
    formats: ['ics', 'csv'],
    description: 'Eksport planu do kalendarza (iCalendar) oraz CSV.',
  },
  webhook: {
    enabled: Boolean(process.env.PLAN_WEBHOOK_URL),
    description: 'Powiadomienie zewnętrznego systemu po wygenerowaniu planu.',
  },
  api: {
    enabled: true,
    description: 'Import/eksport scenariuszy planu przez API.',
  },
});

router.get('/integrations/status', (req, res) => {
  res.json({
    integrations: getIntegrationStatus(),
    timestamp: new Date().toISOString(),
  });
});

const requireIntegrationKey = (req, res, next) => {
  const configuredKey = process.env.INTEGRATION_API_KEY;
  if (!configuredKey) {
    return res.status(503).json({ error: 'Integracja API nie jest skonfigurowana (brak INTEGRATION_API_KEY)' });
  }
  const providedKey = req.headers['x-integration-key'] || '';
  if (typeof providedKey !== 'string' || providedKey.length !== configuredKey.length) {
    return res.status(401).json({ error: 'Nieprawidłowy klucz integracji' });
  }
  let diff = 0;
  for (let i = 0; i < configuredKey.length; i += 1) {
    diff |= configuredKey.charCodeAt(i) ^ providedKey.charCodeAt(i);
  }
  if (diff !== 0) {
    return res.status(401).json({ error: 'Nieprawidłowy klucz integracji' });
  }
  return next();
};

// Eksport scenariusza w formacie CSV lub ICS dla systemów zewnętrznych.
router.get('/integrations/plans/:id/export', requireIntegrationKey, async (req, res) => {
  try {
    const planId = parseInt(req.params.id, 10);
    const format = String(req.query.format || 'csv').toLowerCase();
    if (!Number.isInteger(planId) || planId <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowy ID planu' });
    }
    if (!['csv', 'ics'].includes(format)) {
      return res.status(400).json({ error: 'Dostępne formaty eksportu: csv, ics' });
    }

    const result = await pool.query(
      `SELECT pz.plan_id, pz.zajecia_id, pz.day_of_week, pz.start_time, pz.end_time,
              pr.nazwa AS przedmiot, z.typ,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', w.imie, w.nazwisko)), ''), '') AS wykladowca,
              s.nazwa AS sala, s.budynek,
              STRING_AGG(DISTINCT gd.nazwa, ', ') FILTER (WHERE gd.nazwa IS NOT NULL) AS grupa_nazwa
       FROM plan_zajec pz
       JOIN zajecia z ON pz.zajecia_id = z.idzajecia
       JOIN przedmiot pr ON z.przedmiot_id = pr.idprzedmiotu
       LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, pr.wykladowca_id) = w.idwykladowca
       LEFT JOIN sala s ON pz.sala_id = s.id_sala
       LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
       LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
       WHERE pz.plan_id = $1
       GROUP BY pz.plan_id, pz.zajecia_id, pz.day_of_week, pz.start_time, pz.end_time,
                pr.nazwa, z.typ, w.imie, w.nazwisko, s.nazwa, s.budynek
       ORDER BY pz.day_of_week, pz.start_time`,
      [planId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Plan o podanym ID nie istnieje lub jest pusty' });
    }
    if (format === 'ics') {
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      return res.send(buildPlanIcs(result.rows, { calendarName: `Plan zajęć #${planId}` }));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    return res.send(buildPlanCsv(result.rows));
  } catch (err) {
    console.error('Błąd eksportu integracyjnego planu:', err);
    return res.status(500).json({ error: 'Błąd eksportu planu' });
  }
});

// Import scenariusza z zewnętrznego systemu (JSON z metadanymi i raportem planu).
router.post('/integrations/plans/import', requireIntegrationKey, async (req, res) => {
  const client = await pool.connect();
  try {
    const { scenarioName, scenarioDescription, optimizationProfile, studyMode, selectedSemesters, report } = req.body || {};
    const parsedReport = parseReport(report);
    if (!parsedReport || !parsedReport.results || typeof parsedReport.results !== 'object') {
      return res.status(400).json({ error: 'Pole report musi zawierać obiekt z poprawnym polem results' });
    }
    const name = String(scenarioName || '').trim().slice(0, 150) || null;
    const profile = String(optimizationProfile || 'balanced').trim().slice(0, 50) || 'balanced';
    const mode = String(studyMode || 'STAC').trim().toUpperCase() === 'NSTAC' ? 'NSTAC' : 'STAC';

    await client.query('BEGIN');
    const planRes = await client.query(
      `INSERT INTO plan (data_utworzenia, opis, selected_semesters, study_mode, optimization_profile, scenario_name, scenario_description)
       VALUES (CURRENT_TIMESTAMP, $1, $2, $3, $4, $5, $6)
       RETURNING id_plan`,
      [name || 'Plan zaimportowany', JSON.stringify(Array.isArray(selectedSemesters) ? selectedSemesters : []), mode, profile, name, scenarioDescription || null]
    );
    const planId = planRes.rows[0].id_plan;
    await client.query(
      'INSERT INTO raport (plan_id_fk, zawartosc) VALUES ($1, $2)',
      [planId, JSON.stringify(parsedReport)]
    );
    await client.query('COMMIT');
    return res.status(201).json({ planId, scenarioName: name || `Plan #${planId}`, imported: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Błąd importu integracyjnego planu:', err);
    return res.status(500).json({ error: 'Błąd importu planu' });
  } finally {
    client.release();
  }
});

module.exports = router;
