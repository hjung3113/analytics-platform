import type { PgBoss } from 'pg-boss';

import type { Db } from '../../db/client.js';
import { workspaces } from '../../db/schema/core.js';
import { JOB_WORK_OPTIONS, type JobLog, withJobLogging } from '../../lib/job-log.js';
import { createAddressStateService } from './service.js';

const QUEUE = 'platform.address_states_purge';
const DAILY = '0 3 * * *';

export async function registerAddressStateRetention(boss: PgBoss, deps: { db: Db; log: JobLog }): Promise<void> {
  if (!(await boss.getQueues([QUEUE])).length) {
    throw new Error(`pg-boss queue '${QUEUE}' is not pre-created. Run migrations (0146).`);
  }
  const service = createAddressStateService(deps);
  await boss.work(QUEUE, JOB_WORK_OPTIONS, withJobLogging(deps.log, QUEUE, async () => {
    // A queue consumer can run on any server using this database. Sweep each workspace using its expiry index.
    for (const { id } of await deps.db.select({ id: workspaces.id }).from(workspaces)) {
      await service.purgeExpired(id);
    }
  }));
  await boss.schedule(QUEUE, DAILY, { correlation_id: 'cron' });
}
