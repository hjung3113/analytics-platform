import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { HttpError } from '../../../lib/errors.js';
import { createEntityReader } from '../entity-read.js';
import {
  type PlatformEntity,
  type PlatformEntityReadProvider,
  createEntityReadProviderRegistry,
  nullOnEntityReadRefusal,
} from '../entity-read-provider.js';
import type { PlatformActor } from '../permissions.js';

const ACTOR: PlatformActor = {
  actor_id: randomUUID(),
  workspace_id: randomUUID(),
  role_level: 'admin',
};

describe('platform entity read provider registry', () => {
  it('routes a registered synthetic provider through gateEntity and reports hasType', async () => {
    const id = randomUUID();
    const entity: PlatformEntity = {
      type: 'synthetic',
      id,
      displayId: 'SYN-1',
      title: 'Synthetic record',
      status: 'open',
      extraField: 'kept',
    };
    const read = vi.fn(async () => entity);
    const provider: PlatformEntityReadProvider = { type: 'synthetic', read };
    const reader = createEntityReader(createEntityReadProviderRegistry([provider]));

    expect(reader.hasType('synthetic')).toBe(true);
    expect(await reader.gateEntity(ACTOR, { type: 'synthetic', id, scopeId: null })).toEqual({
      ok: true,
      ref: { type: 'synthetic', id },
      entity,
    });
    expect(read).toHaveBeenCalledWith(
      { actor_id: ACTOR.actor_id, workspace_id: ACTOR.workspace_id, role_level: 'admin' },
      id,
    );
  });

  it('treats an omitted or unregistered kind as Unknown entity type', async () => {
    const reader = createEntityReader(createEntityReadProviderRegistry([]));

    expect(reader.hasType('synthetic')).toBe(false);
    expect(
      await reader.gateEntity(ACTOR, { type: 'synthetic', id: randomUUID(), scopeId: null }),
    ).toEqual({
      ok: false,
      outcome: 'error',
      message: 'Unknown entity type',
    });
  });

  it('rejects duplicate provider registrations', () => {
    const first: PlatformEntityReadProvider = { type: 'synthetic', read: async () => null };
    const second: PlatformEntityReadProvider = { type: 'synthetic', read: async () => null };

    expect(() => createEntityReadProviderRegistry([first, second])).toThrow(
      /Duplicate platform entity read provider: synthetic/,
    );
  });

  it('maps null and non-uuid ids to the same forbidden answer without calling the provider on non-uuid', async () => {
    const read = vi.fn(async () => null);
    const reader = createEntityReader(createEntityReadProviderRegistry([{ type: 'synthetic', read }]));

    const missing = await reader.gateEntity(ACTOR, {
      type: 'synthetic',
      id: randomUUID(),
      scopeId: null,
    });
    const malformed = await reader.gateEntity(ACTOR, {
      type: 'synthetic',
      id: 'not-a-uuid',
      scopeId: null,
    });

    expect(missing).toEqual({ ok: false, outcome: 'forbidden', message: 'Not readable' });
    expect(malformed).toEqual(missing);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('rethrows provider faults instead of returning forbidden', async () => {
    const fault = new Error('upstream fault');
    const reader = createEntityReader(
      createEntityReadProviderRegistry([
        {
          type: 'synthetic',
          read: async () => {
            throw fault;
          },
        },
      ]),
    );

    await expect(
      reader.gateEntity(ACTOR, { type: 'synthetic', id: randomUUID(), scopeId: null }),
    ).rejects.toBe(fault);
  });

  it.each([
    ['not_found.record', new HttpError('not_found.record', 'missing')],
    ['permission.denied', new HttpError('permission.denied', 'denied')],
  ])('nullOnEntityReadRefusal maps %s to null', (_code, error) => {
    expect(nullOnEntityReadRefusal(error)).toBeNull();
  });

  it.each([
    ['internal.unexpected', new HttpError('internal.unexpected', 'boom')],
    ['plain Error', new Error('db down')],
  ])('nullOnEntityReadRefusal rethrows %s', (_label, error) => {
    expect(() => nullOnEntityReadRefusal(error)).toThrow(error);
  });
});
