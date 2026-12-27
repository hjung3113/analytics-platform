import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import type { CheckService } from '../../permissions/check-service.js';
import * as authorization from '../authorization.js';
import type { ReadActorContext } from '../read-service.js';
import { createVocListReaders } from '../read/list.js';
import * as repoRead from '../repo-read.js';

const actor: ReadActorContext = {
  actor_id: '01919b8c-0000-7000-8000-000000000001',
  workspace_id: '01919b8c-0000-7000-8000-000000000002',
  role_level: 'admin',
};

const VOC_ID = '11111111-1111-4111-8111-11111111111a';
const MS_ID = '33333333-3333-4333-8333-333333333333';

const sampleRow: repoRead.VocReadRow = {
  id: VOC_ID,
  workspaceId: actor.workspace_id,
  displayId: 'VOC-11',
  title: '테스트 VOC',
  primaryManagedSystemId: MS_ID,
  analyticsAreaId: null,
  reporterId: actor.actor_id,
  ownerUserId: null,
  ownerTeamId: null,
  severity: 'medium',
  reporterFacingStatus: 'received',
  triageState: 'untriaged',
  triageStateReviewPostponedAt: null,
  sourceContext: 'direct_use',
  descriptionRichContent: null,
  traceId: null,
  createdAt: new Date('2026-07-20T00:00:00.000Z'),
  updatedAt: new Date('2026-07-22T00:00:00.000Z'),
};

describe('listVocs pin_voc_id case normalization (#4845 T15)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not duplicate a row already present in the page when pin_voc_id is uppercase', async () => {
    vi.spyOn(authorization, 'actorReadScope').mockResolvedValue({ kind: 'all' });
    vi.spyOn(authorization, 'actorEffectiveScope').mockResolvedValue({ kind: 'all' });
    vi.spyOn(authorization, 'actorTriageScope').mockResolvedValue({ kind: 'all' });
    vi.spyOn(repoRead, 'listVocsForRead').mockResolvedValue({
      rows: [sampleRow],
      hasMore: false,
      nextCursor: null,
    });
    const pinSpy = vi.spyOn(repoRead, 'selectPinnedVocListRow').mockResolvedValue(sampleRow);
    vi.spyOn(repoRead, 'selectVocAttachmentCounts').mockResolvedValue(new Map());
    vi.spyOn(repoRead, 'selectSimilarVocCounts').mockResolvedValue(new Map());

    const readers = createVocListReaders({
      db: {} as Db,
      checkService: { checkCapability: vi.fn() } as unknown as CheckService,
      entityLinksService: {} as never,
    });

    const result = await readers.listVocs({
      actor,
      query: {
        view: 'triage',
        limit: 20,
        pin_voc_id: VOC_ID.toUpperCase(),
      },
    });

    expect(pinSpy).not.toHaveBeenCalled();
    expect(result.items.map((item) => item.id)).toEqual([VOC_ID]);
  });
});
