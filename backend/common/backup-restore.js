const fs = require('node:fs');
const readline = require('node:readline');
const { pipeline } = require('node:stream/promises');
const { spawnPgDump, spawnPsql } = require('./postgres-cli');

const excludedBackupTables = new Set(['planner_sessions']);
const preservedJsonTables = new Set(['uzytkownicy', 'planner_sessions', 'role_permissions']);
const maxSqlBackupBytes = 100 * 1024 * 1024;
const quoteIdentifier = (identifier) => `"${String(identifier).replace(/"/g, '""')}"`;
const quotePublicTable = (tableName) => `public.${quoteIdentifier(tableName)}`;
const createRestoreError = (status, message) => Object.assign(new Error(message), { status });
const normalizeJsonValue = (column, value) => {
  if (column.data_type !== 'date' || typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return value;
  }
  const date = new Date(value);
  const datePart = value.slice(0, 10);
  const dateOnly = new Date(`${datePart}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || Number.isNaN(dateOnly.getTime())
    || dateOnly.toISOString().slice(0, 10) !== datePart) {
    throw createRestoreError(400, 'Archiwum JSON zawiera nieprawidłową datę.');
  }
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const runProcess = (child) => new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('close', (code, signal) => resolve({ code, signal }));
});

const createPgDumpFile = async (filePath) => {
  const dump = spawnPgDump([
    '--format=plain',
    '--no-owner',
    '--no-acl',
    '--exclude-table-data=planner_sessions',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  dump.stderr.resume();

  const output = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
  try {
    const [exit] = await Promise.all([
      runProcess(dump),
      pipeline(dump.stdout, output),
    ]);
    if (exit.code !== 0) {
      throw new Error(`pg_dump zakończył się błędem (kod ${exit.code}, sygnał ${exit.signal || 'brak'}).`);
    }
  } catch (error) {
    if (!dump.killed) dump.kill();
    throw error;
  }
};

const writeRequestToFile = (req, filePath) => new Promise((resolve, reject) => {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > maxSqlBackupBytes) {
    req.resume();
    reject(createRestoreError(413, 'Plik SQL przekracza limit 100 MB.'));
    return;
  }

  const output = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
  let bytesWritten = 0;
  let settled = false;
  const fail = (error) => {
    if (settled) return;
    settled = true;
    output.destroy();
    req.resume();
    reject(error);
  };

  req.on('data', (chunk) => {
    if (settled) return;
    bytesWritten += chunk.length;
    if (bytesWritten > maxSqlBackupBytes) {
      fail(createRestoreError(413, 'Plik SQL przekracza limit 100 MB.'));
      return;
    }
    if (!output.write(chunk)) {
      req.pause();
      output.once('drain', () => req.resume());
    }
  });
  req.once('end', () => {
    if (!settled) output.end();
  });
  req.once('aborted', () => fail(new Error('Przesyłanie pliku SQL zostało przerwane.')));
  req.once('error', fail);
  output.once('error', fail);
  output.once('finish', () => {
    if (settled) return;
    settled = true;
    resolve(bytesWritten);
  });
});

const validateSqlBackup = async (filePath, size) => {
  if (size === 0) throw createRestoreError(400, 'Przesłany plik SQL jest pusty.');
  const file = await fs.promises.open(filePath, 'r');
  try {
    const header = Buffer.alloc(128);
    const headerRead = await file.read(header, 0, header.length, 0);
    const footerLength = Math.min(512, size);
    const footer = Buffer.alloc(footerLength);
    const footerRead = await file.read(footer, 0, footerLength, size - footerLength);
    if (!header.subarray(0, headerRead.bytesRead).toString('utf8').startsWith('-- PostgreSQL database dump')
      || !footer.subarray(0, footerRead.bytesRead).toString('utf8').includes('-- PostgreSQL database dump complete')) {
      throw createRestoreError(400, 'Wybierz kompletny plik SQL utworzony przez funkcję kopii zapasowej.');
    }
  } finally {
    await file.close();
  }

  const sqlLines = readline.createInterface({
    input: fs.createReadStream(filePath),
    crlfDelay: Infinity,
  });
  let inCopyData = false;
  for await (const line of sqlLines) {
    if (inCopyData) {
      if (/^\s*\\\.\s*$/.test(line)) inCopyData = false;
      continue;
    }
    if (/^\s*COPY\b.*\bFROM\s+stdin;\s*$/i.test(line)) {
      inCopyData = true;
      continue;
    }
    const isAllowedPgDumpCommand = /^\s*\\(?:restrict|unrestrict)\s+[A-Za-z0-9_-]+\s*$/i.test(line);
    if ((/^\s*\\/.test(line) && !isAllowedPgDumpCommand)
      || /^\s*COPY\b.*\bPROGRAM\b/i.test(line)
      || /^\s*(?:CREATE|DROP)\s+DATABASE\b/i.test(line)
      || /^\s*ALTER\s+SYSTEM\b/i.test(line)
      || /^\s*LOAD\b/i.test(line)) {
      throw createRestoreError(400, 'Plik zawiera polecenia niedozwolone w kopii bazy.');
    }
  }
};

const restoreSqlFile = async (uploadedFile, restoreFile) => {
  const owner = quoteIdentifier(process.env.DB_USER);
  await fs.promises.writeFile(
    restoreFile,
    `DROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA public AUTHORIZATION ${owner};\n`,
    { flag: 'wx', mode: 0o600 }
  );
  await pipeline(fs.createReadStream(uploadedFile), fs.createWriteStream(restoreFile, { flags: 'a', mode: 0o600 }));

  const restore = spawnPsql([
    '--no-psqlrc',
    '--set=ON_ERROR_STOP=1',
    '--single-transaction',
    `--file=${restoreFile}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  restore.stdout.resume();
  restore.stderr.resume();
  const exit = await runProcess(restore);
  if (exit.code !== 0) {
    throw createRestoreError(
      400,
      'Nie udało się przywrócić kopii SQL. Transakcja została wycofana, a bieżące dane nie zostały zmienione.'
    );
  }
};

const compareBackupAccounts = async (client, archivedUsers) => {
  if (!Array.isArray(archivedUsers)) {
    throw createRestoreError(400, 'Archiwum JSON nie zawiera listy kont użytkowników.');
  }
  const currentResult = await client.query(
    'SELECT id, login, rola FROM uzytkownicy ORDER BY id FOR SHARE'
  );
  const normalize = (users) => users.map((user) => {
    const id = Number(user.id);
    if (!Number.isSafeInteger(id) || id < 1
      || (user.login !== null && typeof user.login !== 'string')
      || (user.rola !== null && typeof user.rola !== 'string')) {
      throw createRestoreError(400, 'Archiwum JSON zawiera nieprawidłowe dane kont.');
    }
    return JSON.stringify([id, user.login, user.rola]);
  }).sort();

  const archived = normalize(archivedUsers);
  const current = normalize(currentResult.rows);
  if (archived.length !== current.length || archived.some((account, index) => account !== current[index])) {
    throw createRestoreError(
      409,
      'Konta z archiwum JSON różnią się od bieżących. Użyj pliku SQL, aby odtworzyć także konta i hasła.'
    );
  }
};

const orderTablesByForeignKeys = (tableNames, foreignKeys) => {
  const available = new Set(tableNames);
  const dependencies = new Map(tableNames.map((name) => [name, new Set()]));
  foreignKeys.forEach(({ table_name: child, foreign_table: parent }) => {
    if (available.has(child) && available.has(parent) && child !== parent) {
      dependencies.get(child).add(parent);
    }
  });

  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  const visit = (tableName) => {
    if (visited.has(tableName)) return;
    if (visiting.has(tableName)) {
      throw createRestoreError(409, 'Archiwum JSON zawiera zależności tabel, których nie można odtworzyć. Użyj pliku SQL.');
    }
    visiting.add(tableName);
    dependencies.get(tableName).forEach(visit);
    visiting.delete(tableName);
    visited.add(tableName);
    ordered.push(tableName);
  };
  tableNames.forEach(visit);
  return ordered;
};

const restoreJsonBackup = async (pool, backup) => {
  if (backup?.format !== 'plan-zajec-json-backup-v1'
    || !backup.tables || typeof backup.tables !== 'object' || Array.isArray(backup.tables)) {
    throw createRestoreError(400, 'Nieprawidłowy format archiwum JSON aplikacji.');
  }

  const currentTablesResult = await pool.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`
  );
  const currentTableNames = currentTablesResult.rows.map((row) => row.table_name);
  const expectedArchiveTables = currentTableNames.filter((name) => !excludedBackupTables.has(name)).sort();
  const archiveTableNames = Object.keys(backup.tables).sort();
  if (expectedArchiveTables.length !== archiveTableNames.length
    || expectedArchiveTables.some((name, index) => name !== archiveTableNames[index])) {
    throw createRestoreError(409, 'Archiwum JSON ma inną strukturę niż bieżąca baza. Użyj pełnej kopii SQL.');
  }

  const columnsResult = await pool.query(
    `SELECT table_name, column_name, column_default, is_identity, data_type
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`
  );
  const columnsByTable = new Map();
  const sequenceColumns = [];
  columnsResult.rows.forEach((column) => {
    if (!columnsByTable.has(column.table_name)) columnsByTable.set(column.table_name, []);
    columnsByTable.get(column.table_name).push(column);
    if (column.is_identity === 'YES' || String(column.column_default || '').startsWith('nextval(')) {
      sequenceColumns.push(column);
    }
  });

  for (const tableName of expectedArchiveTables) {
    const rows = backup.tables[tableName];
    if (!Array.isArray(rows)) {
      throw createRestoreError(400, `Archiwum JSON zawiera nieprawidłową tabelę „${tableName}”.`);
    }
    const knownColumns = new Set((columnsByTable.get(tableName) || []).map((column) => column.column_name));
    rows.forEach((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)
        || Object.keys(row).some((columnName) => !knownColumns.has(columnName))) {
        throw createRestoreError(400, `Archiwum JSON zawiera nieprawidłowy wiersz w tabeli „${tableName}”.`);
      }
    });
  }

  const foreignKeysResult = await pool.query(
    `SELECT tc.table_name, ccu.table_name AS foreign_table
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON kcu.constraint_name = tc.constraint_name AND kcu.constraint_schema = tc.constraint_schema
     JOIN information_schema.constraint_column_usage ccu
       ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.constraint_schema
     WHERE tc.constraint_type = 'FOREIGN KEY'
       AND tc.constraint_schema = 'public'
       AND ccu.constraint_schema = 'public'`
  );
  const dataTables = expectedArchiveTables.filter((name) => !preservedJsonTables.has(name));
  const insertionOrder = orderTablesByForeignKeys(dataTables, foreignKeysResult.rows);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await compareBackupAccounts(client, backup.tables.uzytkownicy);
    const tableList = dataTables.map(quotePublicTable).join(', ');
    if (tableList) await client.query(`TRUNCATE TABLE ${tableList} RESTART IDENTITY`);
    if (currentTableNames.includes('planner_sessions')) {
      await client.query('DELETE FROM public.planner_sessions');
    }

    for (const tableName of insertionOrder) {
      const tableColumns = columnsByTable.get(tableName) || [];
      const rows = backup.tables[tableName];
      for (const row of rows) {
        const columns = tableColumns
          .map((column) => column.column_name)
          .filter((columnName) => Object.hasOwn(row, columnName));
        if (columns.length === 0) {
          await client.query(`INSERT INTO ${quotePublicTable(tableName)} DEFAULT VALUES`);
          continue;
        }
        const values = columns.map((columnName) => (
          normalizeJsonValue(
            tableColumns.find((column) => column.column_name === columnName),
            row[columnName]
          )
        ));
        const placeholders = values.map((value, index) => `$${index + 1}`);
        const overridesIdentity = tableColumns.some((column) => (
          columns.includes(column.column_name) && column.is_identity === 'YES'
        ));
        await client.query(
          `INSERT INTO ${quotePublicTable(tableName)} (${columns.map(quoteIdentifier).join(', ')})${overridesIdentity ? ' OVERRIDING SYSTEM VALUE' : ''}
           VALUES (${placeholders.join(', ')})`,
          values
        );
      }
    }

    for (const column of sequenceColumns) {
      if (!dataTables.includes(column.table_name)) continue;
      const sequenceResult = await client.query(
        'SELECT pg_get_serial_sequence($1, $2) AS sequence_name',
        [`public.${column.table_name}`, column.column_name]
      );
      const sequenceName = sequenceResult.rows[0]?.sequence_name;
      if (!sequenceName) continue;
      const table = quotePublicTable(column.table_name);
      const columnName = quoteIdentifier(column.column_name);
      const maxResult = await client.query(
        `SELECT MAX(${columnName}) AS max_value, COUNT(*) > 0 AS has_rows FROM ${table}`
      );
      await client.query(
        'SELECT setval($1::regclass, COALESCE($2::bigint, 1), $3::boolean)',
        [sequenceName, maxResult.rows[0].max_value, maxResult.rows[0].has_rows]
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Nie udało się wycofać przywracania archiwum JSON:', rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  createPgDumpFile,
  maxSqlBackupBytes,
  quoteIdentifier,
  restoreJsonBackup,
  restoreSqlFile,
  validateSqlBackup,
  writeRequestToFile,
};
