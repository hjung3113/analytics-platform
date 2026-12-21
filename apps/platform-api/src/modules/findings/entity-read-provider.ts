import {
  type PlatformEntityReadProvider,
  nullOnEntityReadRefusal,
} from '../platform-entity-read/index.js';
import type { FindingsService } from './service.js';

export function createFindingEntityReadProvider(
  findingsService: Pick<FindingsService, 'getFinding'>,
): PlatformEntityReadProvider {
  return {
    type: 'finding',
    extraFields: ['severity', 'managedSystemId'],
    async read(actor, id) {
      try {
        const f = await findingsService.getFinding({ actor, findingId: id });
        return {
          type: 'finding',
          id: f.id,
          displayId: f.display_id,
          title: f.title,
          status: f.status,
          severity: f.severity,
          managedSystemId: f.primary_managed_system_id,
        };
      } catch (error) {
        return nullOnEntityReadRefusal(error);
      }
    },
  };
}
