// One run at a time per target database (#4451). Every run with a database takes the target's lease in its global setup,
// before it drops, resets, seeds or publishes anything, and keeps it until its teardown. Without it a second run could
// truncate rows the first one is testing, or empty the template while the first one copies it.
//
// The lease is a session-level advisory lock: it ends with its connection, so a killed run leaves none behind. An advisory
// lock belongs to one database, but `pg_locks` lists those of the whole server to every role, so runs that hold the lease
// in different databases still see each other.

import { authorizeAdminUrl } from './test-db-clone.js';
import { TestDbRefusedError } from './test-db-guard.js';

const LEASE_KEY = `hashtextextended('test-db-target:' || $1, 0)`;

/**
 * The admin URL when there is one the policy accepts, because Postgres does not copy a database while someone is
 * connected to it. Otherwise the target itself: such a run makes no clones.
 */
async function leaseUrl(env: NodeJS.ProcessEnv): Promise<string> {
  const migrateUrl = env.DATABASE_URL_MIGRATE ?? '';
  if ((env.CI_PG_ADMIN_URL ?? '') === '') return migrateUrl;
  try {
    return await authorizeAdminUrl(env);
  } catch (error) {
    if (!(error instanceof TestDbRefusedError)) throw error;
    return migrateUrl;
  }
}

/** Takes the lease on the authorized `target` (`<host>:<port>/<database>`) and returns its release, or refuses. */
export async function leaseTarget(env: NodeJS.ProcessEnv, target: string): Promise<() => Promise<void>> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: await leaseUrl(env) });
  // An `error` event without a listener would end the run. One lost connection can emit it more than once.
  let warned = false;
  client.on('error', () => {
    if (!warned) console.warn(`[test-db-lease] lost the lease on ${target}: do not start another run on it before this one ends.`);
    warned = true;
  });
  // The same server can be reached under several host names, so only the database name identifies the target on it.
  const database = target.slice(target.indexOf('/') + 1);
  const isTrue = async (text: string): Promise<boolean> => (await client.query<{ yes: boolean }>(text, [database])).rows[0]?.yes === true;

  await client.connect();
  let held = false;
  try {
    // Lock first, then look. Of two runs that start together, the one that looks last sees the other's lock: both may be
    // refused, but never neither.
    held =
      (await isTrue(`select pg_try_advisory_lock(${LEASE_KEY}) as yes`)) &&
      !(await isTrue(`select exists (
          select from pg_locks
           where locktype = 'advisory' and granted and objsubid = 1 and pid <> pg_backend_pid()
             and ((classid::bigint << 32) | objid::bigint) = ${LEASE_KEY}) as yes`));
  } finally {
    if (!held) await client.end();
  }
  if (!held) {
    throw new TestDbRefusedError(
      'target-in-use',
      `Another test run is using the target database ${target}. This run changed nothing. Wait until the other run ends (a watch session holds it until it is closed), or use another target database.`,
    );
  }
  return () => client.end();
}
