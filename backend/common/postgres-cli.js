const { spawn } = require('node:child_process');

const connectionArgs = () => [
  '--host', process.env.DB_HOST,
  '--port', String(process.env.DB_PORT),
  '--username', process.env.DB_USER,
  '--dbname', process.env.DB_DATABASE,
  '--no-password',
];

const connectionEnvironment = () => ({
  ...process.env,
  PGPASSWORD: process.env.DB_PASSWORD,
});

const spawnPgDump = (args = [], options = {}) => spawn(
  process.env.PG_DUMP_PATH || 'pg_dump',
  [...connectionArgs(), ...args],
  {
    env: connectionEnvironment(),
    ...options,
  }
);

const spawnPsql = (args = [], options = {}) => spawn(
  process.env.PSQL_PATH || 'psql',
  [...connectionArgs(), ...args],
  {
    env: connectionEnvironment(),
    ...options,
  }
);

module.exports = { spawnPgDump, spawnPsql };
