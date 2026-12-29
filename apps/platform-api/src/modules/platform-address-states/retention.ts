import type { PgBoss } from 'pg-boss';

import type { Db } from '../../db/client.js';
import { workspaces } from '../../db/schema/core.js';
import { JOB_WORK_OPTIONS, type JobLog, withJobLogging } from '../../lib/job-log.js';
import { createAddressStateService } from './service.js';

export const ADDRESS_STATES_PURGE_QUEUE = 'platform.address_states_purge';
const DAILY = '0 3 * * *';

export async function registerAddressStateRetention(boss: PgBoss, deps: { db: Db; log: JobLog }): Promise<void> {
  if (!(await boss.getQueues([ADDRESS_STATES_PURGE_QUEUE])).length) {
    throw new Error(`pg-boss queue '${ADDRESS_STATES_PURGE_QUEUE}' is not pre-created. Run migrations (0146).`);
  }
  const service = createAddressStateService(deps);
  await boss.work(ADDRESS_STATES_PURGE_QUEUE, JOB_WORK_OPTIONS, withJobLogging(deps.log, ADDRESS_STATES_PURGE_QUEUE, async () => {
    // A queue consumer can run on any server using this database. Sweep each workspace using its expiry index.
    for (const { id } of await deps.db.select({ id: workspaces.id }).from(workspaces)) {
      await service.purgeExpired(id);
    }
  }));
  await boss.schedule(ADDRESS_STATES_PURGE_QUEUE, DAILY, { correlation_id: 'cron' });
}
