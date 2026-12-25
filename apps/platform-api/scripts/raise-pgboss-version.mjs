// Raises `pgboss.version` to the schema of the installed pg-boss package when the row is lower. It runs right after
// `drizzle-kit migrate` where the newer backend is about to start: the migrate call of upgrade.sh (the image entrypoint,
// asked with RAISE_JOB_QUEUE_VERSION=1) and `db:migrate` in development. The identity cutover does not run it: there the
// migration itself writes the number.
//
// Why: going back to a backend with pg-boss 12.18 needs the number set down by hand. The ledger then already holds the
// migration that brings the new schema, so on the next upgrade drizzle-kit applies nothing and leaves the old number.
//
// It never lowers the number. It raises it only when the ledger holds the migration that brings that schema, found by its
// name (NNNN_pgboss_schema_<version>.sql) and content hash; otherwise it fails and changes nothing.
//
// `--report` changes nothing: it prints one line when the row is lower. The release migrate job uses it on every other start,
// because the backend that is running may be the older one, which refuses the higher number.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

// The connection and the migration folder drizzle-kit itself used.
import config from '../drizzle.config.ts';

const reportOnly = process.argv.includes('--report');
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function installedSchemaVersion() {
  const entry = createRequire(import.meta.url).resolve('pg-boss');
  const { pgboss } = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8'));
  if (!Number.isInteger(pgboss?.schema)) throw new Error('the installed pg-boss package names no schema version');
  return pgboss.schema;
}

async function assertMigrationApplied(client, version) {
  const folder = resolve(packageRoot, config.out);
  const file = readdirSync(folder).find((name) => name.endsWith(`_pgboss_schema_${version}.sql`));
  if (!file) throw new Error(`no migration *_pgboss_schema_${version}.sql exists; pgboss.version was not changed`);
  const hash = createHash('sha256').update(readFileSync(join(folder, file))).digest('hex');
  const { rowCount } = await client.query('select 1 from drizzle.__drizzle_migrations where hash = $1', [hash]);
  if (!rowCount) throw new Error(`migration ${file.slice(0, -4)} is not applied; pgboss.version was not changed`);
}

async function main() {
  // A report must not hold up the start it runs in.
  const limits = reportOnly ? { connectionTimeoutMillis: 5000, query_timeout: 5000 } : {};
  const client = new pg.Client({ connectionString: config.dbCredentials.url, ...limits });
  // A failed query rejects by itself; without a listener a lost connection would end the process with the raw error.
  client.on('error', () => {});
  await client.connect();
  try {
    const { rows } = await client.query('select version from pgboss.version');
    if (rows.length !== 1) throw new Error(`pgboss.version holds ${rows.length} rows, expected 1`);
    const target = installedSchemaVersion();
    const [{ version }] = rows;
    if (version >= target) return;
    if (reportOnly) {
      console.info(
        `raise-pgboss-version: pgboss.version is ${version} and the pg-boss of this image has schema ${target}; not raised (a rolled-back backend needs the lower version). upgrade.sh raises it.`,
      );
      return;
    }
    await assertMigrationApplied(client, target);
    await client.query('update pgboss.version set version = $1 where version < $1', [target]);
    console.info(`raise-pgboss-version: pgboss.version raised from ${version} to ${target}`);
  } finally {
    await client.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(`raise-pgboss-version: ${error.message || error.code}`);
  process.exitCode = 1;
}
