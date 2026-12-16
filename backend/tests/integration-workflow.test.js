const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const bcrypt = require('bcrypt');
const { Client } = require('pg');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  require('dotenv').config({ path: envPath });
}

const createApp = () => {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api', require('../routes/auth'));
  app.use('/api/auth', require('../routes/admin-settings'));
  app.use('/api/plan/', require('../routes/plan'));
  app.use('/api', require('../routes/availability'));
  app.use('/api', require('../routes/planista'));
  return app;
};

const baseSchemaSql = `
CREATE TABLE uzytkownicy (
  id SERIAL PRIMARY KEY,
  rola VARCHAR(50),
  login VARCHAR(50) UNIQUE,
  haslo VARCHAR(255)
);
CREATE TABLE wykladowca (
  idwykladowca SERIAL PRIMARY KEY,
  uzytkownicy_id INT,
  imie VARCHAR(50),
  nazwisko VARCHAR(50),
  tytul_naukowy VARCHAR(50)
);
CREATE TABLE przedmiot (
  idprzedmiotu SERIAL PRIMARY KEY,
  wykladowca_id INT,
  nazwa VARCHAR(150),
  typ VARCHAR(50),
  ilosc_godz INT,
  semestr VARCHAR(20),
  tryb VARCHAR(20),
  specjalnosc VARCHAR(50)
);
CREATE TABLE sala (
  id_sala SERIAL PRIMARY KEY,
  nazwa VARCHAR(50) NOT NULL UNIQUE,
  pojemnosc INT,
  budynek VARCHAR(50),
  limit_studentow INT
);
CREATE TABLE slots (
  id_slot SERIAL PRIMARY KEY,
  day_of_week VARCHAR(20) NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  UNIQUE(day_of_week, start_time, end_time)
);
CREATE TABLE zajecia (
  idzajecia SERIAL PRIMARY KEY,
  przedmiot_id INT,
  wykladowca_id INT,
  typ VARCHAR(50),
  czas TIME NOT NULL,
  sala_id INT,
  grupa_id INT,
  grupa INT,
  data_rozpoczecia DATE,
  data_zakonczenia DATE,
  dozwolone_dni TEXT[],
  tydzien_od SMALLINT,
  tydzien_do SMALLINT,
  cykl_tygodniowy VARCHAR(20) NOT NULL DEFAULT 'co_tydzien'
);
CREATE TABLE grupa (
  id_grupa SERIAL PRIMARY KEY,
  student_id INT,
  ilosc INT,
  zajecia_id INT
);
CREATE TABLE grupy_dziekanskie (
  id_grupy SERIAL PRIMARY KEY,
  nazwa VARCHAR(30) NOT NULL,
  rok_akademicki VARCHAR(10)
);
CREATE TABLE student (
  idstudent SERIAL PRIMARY KEY,
  zajecia_id INT,
  uzytkownicy_id INT,
  imie VARCHAR(50),
  nazwisko VARCHAR(50),
  nr_albumu INT,
  rok_semestr VARCHAR(10),
  tryb VARCHAR(10),
  specjalnosc VARCHAR(50)
);
CREATE TABLE preferencje_wykladowcy (
  wykladowca_id INT NOT NULL,
  slot_id INT NOT NULL,
  waga_kary INT NOT NULL DEFAULT 1
);
CREATE TABLE plan (
  id_plan SERIAL PRIMARY KEY,
  data_utworzenia TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  opis TEXT,
  wygenerowany_przez TEXT,
  selected_semesters JSONB,
  study_mode VARCHAR(10)
);
CREATE TABLE wykladowca_availability (
  wykladowca_id INT NOT NULL,
  rok_akademicki VARCHAR(10) NOT NULL,
  semestr_numer VARCHAR(10) NOT NULL,
  tryb_studiow VARCHAR(20) NOT NULL,
  availability JSONB NOT NULL DEFAULT '{}'::jsonb,
  specjalnosc VARCHAR(255) NOT NULL DEFAULT ''
);
CREATE TABLE wykladowca_availability_proposed (
  wykladowca_id INT NOT NULL,
  rok_akademicki VARCHAR(10) NOT NULL,
  semestr_numer VARCHAR(10) NOT NULL,
  tryb_studiow VARCHAR(20) NOT NULL,
  availability JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitted_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  specjalnosc VARCHAR(100) NOT NULL DEFAULT ''
);
`;

const getCurrentAcademicYear = () => {
  const now = new Date();
  const year = now.getFullYear();
  return now.getMonth() >= 9 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
};

test('kluczowe scenariusze API działają na tymczasowej bazie z automatycznym sprzątaniem', async (t) => {
  const requiredEnv = ['DB_USER', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT', 'DB_DATABASE'];
  if (requiredEnv.some((name) => !process.env[name])) {
    t.skip('Brak zmiennych DB_* - pomijam test integracyjny.');
    return;
  }

  const adminClient = new Client({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_DATABASE,
  });
  try {
    await adminClient.connect();
  } catch (error) {
    t.skip(`Brak dostępnego PostgreSQL (${error.message}) - pomijam test integracyjny.`);
    return;
  }

  const tempDbName = `plan_test_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await adminClient.query(`CREATE DATABASE "${tempDbName}"`);

  let pool;
  let server;
  let baseUrl;
  const originalDatabase = process.env.DB_DATABASE;

  try {
    process.env.DB_DATABASE = tempDbName;
    pool = require('../db');

    await pool.query(baseSchemaSql);
    const migrationsDir = path.join(__dirname, '..', 'db', 'migrations');
    const migrationFiles = fs.readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const file of migrationFiles) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await pool.query(sql);
    }

    const password = 'test-password';
    const passwordHash = await bcrypt.hash(password, 4);
    const createUser = async (login, role) => {
      const result = await pool.query(
        'INSERT INTO uzytkownicy (rola, login, haslo) VALUES ($1, $2, $3) RETURNING id',
        [role, login, passwordHash]
      );
      return result.rows[0].id;
    };
    await createUser('admin_test', 'administrator');
    await createUser('planista_test', 'planista');
    await createUser('dyrektor_test', 'dyrektor');
    const lecturerUserId = await createUser('wykladowca_test', 'wykladowca');
    const lecturerResult = await pool.query(
      `INSERT INTO wykladowca (uzytkownicy_id, imie, nazwisko, tytul_naukowy)
       VALUES ($1, 'Jan', 'Kowalski', 'dr') RETURNING idwykladowca`,
      [lecturerUserId]
    );
    const lecturerId = lecturerResult.rows[0].idwykladowca;
    const roomResult = await pool.query(
      `INSERT INTO sala (nazwa, pojemnosc, budynek, limit_studentow)
       VALUES ('A-101', 40, 'A', 40) RETURNING id_sala`
    );
    const roomId = roomResult.rows[0].id_sala;

    const subjectOneResult = await pool.query(
      `INSERT INTO przedmiot (wykladowca_id, nazwa, typ, ilosc_godz, semestr, tryb, specjalnosc)
       VALUES ($1, 'Programowanie', 'Wykład', 2, '1', 'STAC', 'INF') RETURNING idprzedmiotu`,
      [lecturerId]
    );
    const subjectOneId = subjectOneResult.rows[0].idprzedmiotu;
    const courseOneResult = await pool.query(
      `INSERT INTO zajecia (przedmiot_id, wykladowca_id, typ, czas, sala_id, grupa, cykl_tygodniowy)
       VALUES ($1, $2, 'Wykład', '09:00', $3, 1, 'co_tydzien') RETURNING idzajecia`,
      [subjectOneId, lecturerId, roomId]
    );
    const courseOneId = courseOneResult.rows[0].idzajecia;

    const subjectTwoResult = await pool.query(
      `INSERT INTO przedmiot (wykladowca_id, nazwa, typ, ilosc_godz, semestr, tryb, specjalnosc)
       VALUES ($1, 'Bazy danych', 'Laboratorium', 2, '2', 'STAC', '') RETURNING idprzedmiotu`,
      [lecturerId]
    );
    const subjectTwoId = subjectTwoResult.rows[0].idprzedmiotu;
    const courseTwoResult = await pool.query(
      `INSERT INTO zajecia (przedmiot_id, wykladowca_id, typ, czas, sala_id, grupa, cykl_tygodniowy)
       VALUES ($1, $2, 'Laboratorium', '10:00', $3, 1, 'co_tydzien') RETURNING idzajecia`,
      [subjectTwoId, lecturerId, roomId]
    );
    const courseTwoId = courseTwoResult.rows[0].idzajecia;

    const studentResult = await pool.query(
      `INSERT INTO student (imie, nazwisko, nr_albumu, rok_semestr, tryb, specjalnosc)
       VALUES ('Anna', 'Nowak', 1001, '1', 'STAC', 'INF') RETURNING idstudent`
    );
    await pool.query(
      'INSERT INTO grupa (student_id, ilosc, zajecia_id) VALUES ($1, 1, $2)',
      [studentResult.rows[0].idstudent, courseOneId]
    );
    await pool.query(
      `INSERT INTO slots (day_of_week, start_time, end_time)
       VALUES ('Poniedzialek', '08:00', '09:00'), ('Poniedzialek', '09:00', '10:00'),
              ('Wtorek', '10:00', '11:00')`
    );

    const app = createApp();
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const request = async (urlPath, { method = 'GET', body, cookie } = {}) => {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cookie) headers.Cookie = cookie;
      const response = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let parsed = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text };
        }
      }
      return { status: response.status, body: parsed, headers: response.headers };
    };
    const login = async (username) => {
      const response = await request('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      assert.equal(response.status, 200, `Logowanie ${username} powinno się udać`);
      const sessionCookie = response.headers.get('set-cookie')?.split(';')[0];
      assert.ok(sessionCookie?.startsWith('planner_session='));
      return sessionCookie;
    };

    const academicYear = getCurrentAcademicYear();
    const lecturerAvailability = {
      Poniedzialek: {
        enabled: true,
        segments: [{ start: '08:00', end: '20:00' }],
      },
    };
    const generatedPlanKeyHolder = {};

    await t.test('zatwierdzanie dostępności wykładowcy', async () => {
      let response = await request(`/api/plan/wykladowca/${lecturerId}/propose-availability`, {
        method: 'POST',
        body: {
          availability: lecturerAvailability,
          rok_akademicki: academicYear,
          semestr_numer: '1',
          tryb_studiow: 'STAC',
          specjalnosc: 'INF',
        },
      });
      assert.equal(response.status, 200);

      response = await request('/api/plan/availability/proposals');
      assert.equal(response.status, 200);
      const proposal = response.body.proposals.find(
        (item) => Number(item.wykladowca_id) === lecturerId
      );
      assert.ok(proposal, 'Zgłoszona dostępność powinna być widoczna na liście propozycji');
      assert.deepEqual(proposal.availability, lecturerAvailability);

      response = await request(`/api/plan/wykladowca/${lecturerId}/availability`, {
        method: 'PUT',
        body: {
          availability: lecturerAvailability,
          rok_akademicki: academicYear,
          semestr_numer: '1',
          tryb_studiow: 'STAC',
          specjalnosc: 'INF',
        },
      });
      assert.equal(response.status, 200);

      const query = new URLSearchParams({
        rok_akademicki: academicYear,
        semestr_numer: '1',
        tryb_studiow: 'STAC',
        specjalnosc: 'INF',
      });
      response = await request(`/api/plan/wykladowca/${lecturerId}/availability?${query}`);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.approved, lecturerAvailability);
      assert.equal(response.body.proposed, null);

      response = await request('/api/plan/availability/proposals');
      assert.equal(
        response.body.proposals.some((item) => Number(item.wykladowca_id) === lecturerId),
        false
      );
    });

    await t.test('generowanie i zapis planu', async () => {
      const response = await request('/api/planista/generate', {
        method: 'POST',
        body: {
          selectedSemesters: ['1|STAC|INF'],
          effectiveSelectedSemesters: ['1|STAC|INF'],
          selectedSubjectIds: [subjectOneId],
          selectedLecturerIds: [lecturerId],
          selectedRoomIds: [roomId],
          selectedDays: ['Poniedzialek'],
          studyMode: 'STAC',
          algorithm: 'heuristic',
          randomize: false,
          progressId: 'integration-generate-1',
        },
      });
      assert.equal(response.status, 200);
      const planId = Number(response.body.metadata?.id_plan);
      assert.ok(Number.isInteger(planId) && planId > 0);
      const planKeys = Object.keys(response.body.results || {});
      assert.ok(planKeys.length > 0, 'Generator powinien zwrócić co najmniej jeden wariant');
      const planKey = planKeys[0];
      const variant = response.body.results[planKey];
      assert.ok(Array.isArray(variant.plan) && variant.plan.length > 0);
      assert.equal(Number(variant.plan[0].sourceId ?? variant.plan[0].courseId), courseOneId);

      const persisted = await pool.query(
        `SELECT COUNT(pz.id_plan_zajec)::int AS entries
         FROM plan p LEFT JOIN plan_zajec pz ON pz.plan_id = p.id_plan
         WHERE p.id_plan = $1 GROUP BY p.id_plan`,
        [planId]
      );
      assert.equal(Number(persisted.rows[0].entries), variant.plan.length);

      generatedPlanKeyHolder.planId = planId;
      generatedPlanKeyHolder.planKey = planKey;
    });

    await t.test('ręczna edycja planu', async () => {
      let response = await request('/api/plan/manual', {
        method: 'POST',
        body: {
          semester: '2',
          studyMode: 'STAC',
          specialization: '',
          createdBy: 'planista_test',
        },
      });
      assert.equal(response.status, 201);
      const manualPlanId = response.body.planId;
      const manualPlanKey = response.body.planKey;
      assert.equal(manualPlanKey, '2|Ogólne|STAC');

      response = await request(`/api/plan/${manualPlanId}/manual-entry`, {
        method: 'POST',
        body: {
          courseId: courseTwoId,
          roomId,
          day: 'Wtorek',
          startTime: '10:00',
          duration: 90,
          planKey: manualPlanKey,
        },
      });
      assert.equal(response.status, 201);
      const planEntryId = response.body.entry.planEntryId;
      assert.ok(planEntryId);

      response = await request(`/api/plan/${manualPlanId}/move`, {
        method: 'PUT',
        body: {
          planEntryId,
          day: 'Środa',
          startTime: '12:00',
        },
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.day, 'Środa');
      assert.equal(response.body.time, '12:00 - 13:30');

      const persisted = await pool.query(
        `SELECT day_of_week, start_time::text AS start_time, end_time::text AS end_time
         FROM plan_zajec WHERE plan_id = $1 AND id_plan_zajec = $2`,
        [manualPlanId, planEntryId]
      );
      assert.equal(persisted.rows.length, 1);
      assert.equal(persisted.rows[0].day_of_week, 'Środa');
      assert.equal(persisted.rows[0].start_time, '12:00:00');
      assert.equal(persisted.rows[0].end_time, '13:30:00');

      const reportResult = await pool.query(
        'SELECT zawartosc FROM raport WHERE plan_id_fk = $1',
        [manualPlanId]
      );
      const report = reportResult.rows[0].zawartosc;
      assert.equal(report.results[manualPlanKey].plan[0].day, 'Środa');
      assert.equal(report.results[manualPlanKey].plan[0].time, '12:00 - 13:30');

      generatedPlanKeyHolder.manualPlanId = manualPlanId;
      generatedPlanKeyHolder.manualPlanKey = manualPlanKey;
    });

    await t.test('przekazanie do akceptacji, zatwierdzenie i publikacja', async () => {
      const { planId, planKey, manualPlanId, manualPlanKey } = generatedPlanKeyHolder;
      const planistaCookie = await login('planista_test');
      const dyrektorCookie = await login('dyrektor_test');
      const adminCookie = await login('admin_test');

      let response = await request('/api/auth/plan-reviews', {
        method: 'POST',
        cookie: planistaCookie,
        body: { planId, planKey, status: 'pending_review' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'pending_review');

      response = await request('/api/plan/list?currentOnly=true&publishedOnly=true');
      assert.equal(response.status, 200);
      assert.equal(
        response.body.some((item) => Number(item.planId) === Number(planId) && item.planKey === planKey),
        false,
        'Wariant oczekujący na zatwierdzenie nie powinien być publiczny'
      );

      response = await request('/api/auth/plan-reviews', {
        method: 'POST',
        cookie: dyrektorCookie,
        body: { planId, planKey, status: 'approved', comment: 'Zatwierdzono w testach' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.status, 'approved');

      response = await request('/api/plan/list?currentOnly=true&publishedOnly=true');
      assert.equal(
        response.body.some((item) => Number(item.planId) === Number(planId) && item.planKey === planKey),
        true,
        'Zatwierdzony wariant powinien być publiczny'
      );

      response = await request('/api/plan/list?currentOnly=true&publishedOnly=true');
      assert.equal(
        response.body.some((item) => Number(item.planId) === Number(manualPlanId) && item.planKey === manualPlanKey),
        false,
        'Nieopublikowany plan ręczny nie powinien być publiczny'
      );

      response = await request('/api/auth/published-plans', {
        method: 'POST',
        cookie: adminCookie,
        body: { planId: manualPlanId, planKey: manualPlanKey },
      });
      assert.equal(response.status, 200);
      assert.ok(response.body.publishedSelections.some(
        (selection) => Number(selection.planId) === Number(manualPlanId) && selection.planKey === manualPlanKey
      ));

      response = await request('/api/auth/published-plans', { cookie: adminCookie });
      assert.equal(response.status, 200);
      assert.ok(response.body.some(
        (selection) => Number(selection.planId) === Number(manualPlanId) && selection.planKey === manualPlanKey
      ));

      response = await request('/api/plan/list?currentOnly=true&publishedOnly=true');
      assert.ok(response.body.some(
        (item) => Number(item.planId) === Number(manualPlanId) && item.planKey === manualPlanKey
      ));

      response = await request('/api/auth/published-plans', {
        method: 'DELETE',
        cookie: adminCookie,
        body: { planKey: manualPlanKey },
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.publishedSelections.some(
        (selection) => selection.planKey === manualPlanKey
      ), false);

      response = await request('/api/plan/list?currentOnly=true&publishedOnly=true');
      assert.equal(
        response.body.some((item) => Number(item.planId) === Number(manualPlanId) && item.planKey === manualPlanKey),
        false,
        'Cofnięcie publikacji powinno ukryć plan ręczny'
      );

      // Weryfikacja historii decyzji, wersjonowania i powiadomień.
      response = await request(`/api/auth/plan-reviews/history?planId=${planId}&planKey=${encodeURIComponent(planKey)}`, {
        cookie: dyrektorCookie,
      });
      assert.equal(response.status, 200);
      assert.ok(response.body.length >= 2);
      assert.equal(response.body[0].status, 'approved');
      assert.equal(response.body[0].reviewedBy, 'dyrektor_test');
      assert.equal(response.body[1].status, 'pending_review');
      assert.equal(response.body[1].reviewedBy, 'planista_test');

      response = await request(`/api/auth/plan-versions?planId=${manualPlanId}`, {
        cookie: planistaCookie,
      });
      assert.equal(response.status, 200);
      const manualVersions = response.body;
      assert.ok(manualVersions.length >= 3, 'Plan ręczny powinien mieć migawki zmian');
      const versionTwo = manualVersions.find((version) => Number(version.versionNumber) === 2);
      const versionThree = manualVersions.find((version) => Number(version.versionNumber) === 3);
      assert.ok(versionTwo && versionThree);
      assert.ok(versionTwo.createdAt && versionTwo.reason);

      const compareQuery = new URLSearchParams({
        leftVersionId: String(versionTwo.id),
        rightVersionId: String(versionThree.id),
        planKey: manualPlanKey,
      });
      response = await request(`/api/auth/plan-versions/compare?${compareQuery}`, {
        cookie: planistaCookie,
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.summary.changed, 1);
      assert.equal(response.body.summary.moved, 1);
      assert.equal(response.body.changed[0].changes.find((change) => change.field === 'day').before, 'Wtorek');
      assert.equal(response.body.changed[0].changes.find((change) => change.field === 'day').after, 'Środa');

      const compareAddedQuery = new URLSearchParams({
        leftVersionId: String(manualVersions.find((version) => Number(version.versionNumber) === 1).id),
        rightVersionId: String(versionTwo.id),
        planKey: manualPlanKey,
      });
      response = await request(`/api/auth/plan-versions/compare?${compareAddedQuery}`, {
        cookie: planistaCookie,
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.summary.added, 1);

      response = await request(`/api/auth/plan-versions?planId=${manualPlanId}`);
      assert.equal(response.status, 401);
      response = await request(`/api/auth/plan-versions/compare?leftVersionId=${versionTwo.id}&rightVersionId=${versionThree.id}`);
      assert.equal(response.status, 401);
      response = await request('/api/auth/plan-versions/compare', { cookie: planistaCookie });
      assert.equal(response.status, 400);

      response = await request('/api/auth/notifications', { cookie: dyrektorCookie });
      assert.equal(response.status, 200);
      assert.ok(response.body.unreadCount > 0);
      const pendingNotification = response.body.notifications.find(
        (notification) => notification.type === 'plan_review_pending'
          && Number(notification.planId) === Number(planId)
      );
      assert.ok(pendingNotification);
      assert.equal(pendingNotification.isRead, false);

      response = await request(`/api/auth/notifications/${pendingNotification.id}/read`, {
        method: 'POST',
        cookie: dyrektorCookie,
        body: {},
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.isRead, true);

      response = await request('/api/auth/notifications/read-all', {
        method: 'POST',
        cookie: dyrektorCookie,
        body: {},
      });
      assert.equal(response.status, 200);
      assert.ok(response.body.updated >= 0);

      response = await request('/api/auth/notifications', { cookie: planistaCookie });
      assert.equal(response.status, 200);
      assert.ok(response.body.notifications.some(
        (notification) => notification.type === 'plan_review_approved'
          && Number(notification.planId) === Number(planId)
      ));
      assert.ok(response.body.notifications.some(
        (notification) => notification.type === 'availability_proposal'
      ));

      const lecturerCookie = await login('wykladowca_test');
      response = await request('/api/auth/notifications', { cookie: lecturerCookie });
      assert.equal(response.status, 200);
      assert.ok(response.body.notifications.some(
        (notification) => notification.type === 'availability_approved'
      ));

      const icsResponse = await fetch(
        `${baseUrl}/api/plan/${planId}/export.ics?planKey=${encodeURIComponent(planKey)}`
      );
      assert.equal(icsResponse.status, 200);
      assert.match(icsResponse.headers.get('content-type') || '', /text\/calendar/);
      assert.match(icsResponse.headers.get('content-disposition') || '', /\.ics/);
      const icsBody = await icsResponse.text();
      assert.ok(icsBody.startsWith('BEGIN:VCALENDAR'));
      assert.match(icsBody, /BEGIN:VEVENT/);
      assert.match(icsBody, /SUMMARY:Programowanie/);
      assert.match(icsBody, /DTSTART;TZID=Europe\/Warsaw:/);

      response = await request('/api/plan/999999/export.ics');
      assert.equal(response.status, 404);
    });
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
    if (pool) {
      await pool.end().catch(() => {});
    }
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [tempDbName]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS "${tempDbName}"`);
    } finally {
      if (originalDatabase === undefined) delete process.env.DB_DATABASE;
      else process.env.DB_DATABASE = originalDatabase;
      await adminClient.end();
    }
  }
});
