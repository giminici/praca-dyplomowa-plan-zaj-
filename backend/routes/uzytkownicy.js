const express = require('express');
const pool = require('../db');
const { requireAdministrator } = require('./admin-settings');

const router = express.Router();
const safeAccountColumns = 'id, rola, login';

router.use('/uzytkownicy', requireAdministrator);

router.get('/uzytkownicy', async (req, res, next) => {
  try {
    const result = await pool.query(`SELECT ${safeAccountColumns} FROM uzytkownicy ORDER BY id`);
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

router.get('/uzytkownicy/:id', async (req, res, next) => {
  const userId = Number(req.params.id);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ error: 'Parametr id musi być dodatnią liczbą całkowitą.' });
  }

  try {
    const result = await pool.query(
      `SELECT ${safeAccountColumns} FROM uzytkownicy WHERE id = $1`,
      [userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Dany element nie istnieje.' });
    }
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

router.get('/uzytkownicy/:id/:idt', async (req, res, next) => {
  const startId = Number(req.params.id);
  const endId = Number(req.params.idt);
  if (!Number.isSafeInteger(startId) || startId < 1 || !Number.isSafeInteger(endId) || endId < startId) {
    return res.status(400).json({ error: 'Parametry id i idt muszą określać prawidłowy przedział.' });
  }

  try {
    const result = await pool.query(
      `SELECT ${safeAccountColumns} FROM uzytkownicy WHERE id >= $1 AND id <= $2 ORDER BY id`,
      [startId, endId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'W tym przedziale nie ma elementów.' });
    }
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

router.all('/uzytkownicy', (req, res) => {
  res.status(410).json({ error: 'Zarządzanie kontami jest dostępne przez /auth/users.' });
});

router.all('/uzytkownicy/:id', (req, res) => {
  res.status(410).json({ error: 'Zarządzanie kontami jest dostępne przez /auth/users.' });
});

router.all('/uzytkownicy/:id/:idt', (req, res) => {
  res.status(410).json({ error: 'Zarządzanie kontami jest dostępne przez /auth/users.' });
});

module.exports = router;
