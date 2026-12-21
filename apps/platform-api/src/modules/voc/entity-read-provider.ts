import {
  type PlatformEntityReadProvider,
  nullOnEntityReadRefusal,
} from '../platform-entity-read/index.js';
import type { VocReadService } from './read-service.js';

export function createVocEntityReadProvider(
  vocReadService: Pick<VocReadService, 'resolveVocReference'>,
): PlatformEntityReadProvider {
  return {
    type: 'voc',
    extraFields: [],
    async read(actor, id) {
      try {
        const ref = await vocReadService.resolveVocReference({ actor, vocId: id });
        if (ref.visibility_state !== 'allowed') return null;
        return {
          type: 'voc',
          id: ref.id,
          displayId: ref.display_id,
          title: ref.title,
          status: ref.reporter_facing_status,
        };
      } catch (error) {
        return nullOnEntityReadRefusal(error);
      }
    },
  };
}
