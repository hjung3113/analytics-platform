import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import type { ActorContext } from '../../permissions/check-service.js';
import { createSavedViewsService } from '../service.js';

const actor: ActorContext = { actor_id: 'actor', workspace_id: 'workspace', role_level: 'admin' };
const saved = {
  id: 'view-id',
  surface: 'voc',
  name: 'View',
  createdAt: new Date('2026-05-01T00:00:00Z'),
  updatedAt: new Date('2026-05-01T00:00:00Z'),
};

function createHarness() {
  const existingFilter = { view: 'inbox', tab: 'mine' };
  const returning = ({ filterPayload }: { filterPayload: unknown }) => ({
    returning: async () => [{ ...saved, filterPayload }],
  });
  const values = vi.fn(returning);
  const insert = vi.fn(() => ({ values }));
  const update = vi.fn(() => ({
    set: (input: { filterPayload: unknown }) => ({ where: () => returning(input) }),
  }));
  const db = {
    insert,
    update,
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ ...saved, filterPayload: existingFilter }] }),
      }),
    }),
  } as unknown as Db;
  return { service: createSavedViewsService({ db }), insert, update, values };
}

describe('VOC saved-view writes', () => {
  it.each(['triage', 'my'].flatMap(view => ['all', 'mine'].map(tab => ({ view, tab }))))(
    'rejects $tab on a $view saved filter before create or update writes',
    async (filter) => {
      const { service, insert, update } = createHarness();
      const results = await Promise.allSettled([
        service.create(actor, { name: saved.name, surface: 'voc', filter }),
        service.update(actor, saved.id, { filter }),
      ]);
      expect(results).toEqual(Array.from({ length: 2 }, () => ({
        status: 'rejected',
        reason: expect.objectContaining({ code: 'validation.failed' }),
      })));
      expect(insert).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it.each([
    { view: 'inbox', tab: 'all', 'filter.owner': 'assigned,unassigned' },
    { view: 'inbox', tab: 'mine', 'filter.severity': 'high,critical', q: '  search  ' },
    { view: 'triage', managed_system_id: 'all' },
    { view: 'my', managed_system_id: '8b6c5185-bb7e-47a3-b30c-c99405e7d10c' },
  ])('preserves the wire filter %j when saving', async (filter) => {
    const { service, values } = createHarness();
    const result = await service.create(actor, { name: saved.name, surface: 'voc', filter });
    expect(result.filter).toEqual(filter);
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ filterPayload: filter }));
  });
});
