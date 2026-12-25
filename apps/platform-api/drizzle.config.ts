import { defineConfig } from 'drizzle-kit';

// Per FO ADR-0015: hand-reviewed SQL files; no `drizzle-kit push` outside local dev.
// Drizzle CLI must connect as platform_migrate (full DDL/DML), never as platform_app.
// DATABASE_URL_MIGRATE is the migration-only connection; DATABASE_URL is the
// runtime app connection (platform_app) and is intentionally NOT consulted here.
const migrateUrl =
  process.env.DATABASE_URL_MIGRATE ??
  'postgres://platform_migrate:platform_migrate@localhost:5432/platform';

export default defineConfig({
  // `schema` points at the pre-bundled CJS file produced by
  // scripts/bundle-schema.mjs (run automatically by `db:generate`): it reads the
  // workspace constants from source, so generation needs no package build first.
  // drizzle-kit 0.31.11 itself resolves the `.js` specifiers of #422. Bundle drizzle-orm externals resolve
  // from apps/platform-api/node_modules as usual.
  schema: './.drizzle-schema/schema.cjs',
  // The drift gate (scripts/gates/db-migration-drift-gate.mjs) redirects this
  // to a throwaway copy of migrations via DRIZZLE_OUT: drizzle-kit's CLI
  // `--out` flag bypasses this config file entirely (schema/dialect drop to
  // undefined), so the env var is the only way to reuse the real config.
  out: process.env.DRIZZLE_OUT ?? './migrations',
  dialect: 'postgresql',
  schemaFilter: [
    'core',
    'permission',
    'voc',
    'voc_cluster',
    'finding',
    'task',
    'task_request',
    'survey',
    'knowledge',
    'improvement',
    'log_lifecycle',
    'log_rules',
    'log_explorer',
    'log_datasets',
    'dashboard',
    'platform',
    'eqv',
  ],
  dbCredentials: {
    url: migrateUrl,
  },
  strict: true,
  verbose: true,
});
