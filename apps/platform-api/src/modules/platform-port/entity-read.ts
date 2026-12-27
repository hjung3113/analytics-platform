// One read gate for platform entities (platform ADR-0069 decisions 6 and 9): `getEntity` and `entityAudit`
// both go through `gateEntity`, whose read decision is the registered provider's detail-read decision —
// never a repo and never the entity-link provider `canRead` (looser than the screen detail endpoints).
// A denial carries no row fields.

import { isUuid } from '../../lib/input/fields.js';
import { parseEntityRef } from './audit-query.js';
import type {
  PlatformEntity,
  PlatformEntityActor,
  PlatformEntityReadProviderRegistry,
} from '../platform-entity-read/index.js';
import { projectPlatformEntity } from '../platform-entity-read/index.js';
import type { Outcome } from './envelope.js';
import type { PlatformActor } from './permissions.js';
import { ROLE_LEVEL_VALUES } from '@ap/feature-shared/core';

export type EntityGate =
  | { ok: true; ref: { type: string; id: string }; entity: PlatformEntity }
  | { ok: false; outcome: Outcome; message: string };

export function createEntityReader(providers: PlatformEntityReadProviderRegistry) {
  function hasType(type: string): boolean {
    return providers.has(type);
  }

  async function readEntity(
    actor: PlatformActor,
    type: string,
    id: string,
  ): Promise<PlatformEntity | null> {
    const provider = providers.get(type);
    if (!provider) return null;
    const roleLevel = ROLE_LEVEL_VALUES.find((r) => r === actor.role_level) ?? 'user';
    const ctx: PlatformEntityActor = {
      actor_id: actor.actor_id,
      workspace_id: actor.workspace_id,
      role_level: roleLevel,
    };
    const entity = await provider.read(ctx, id);
    return entity ? projectPlatformEntity(entity, provider.extraFields) : null;
  }

  /**
   * Order shared by both methods: parse → `error`; scoped → `error`; type → `error`; a non-uuid id,
   * a missing row and an unreadable row → one `forbidden` "Not readable" (existence is never revealed).
   */
  async function gateEntity(actor: PlatformActor, body: unknown): Promise<EntityGate> {
    const ref = parseEntityRef(body);
    if (!ref) return { ok: false, outcome: 'error', message: 'Invalid entity reference' };
    if (ref.scopeId !== null)
      return { ok: false, outcome: 'error', message: 'Entity has no scope' };
    if (!providers.has(ref.type)) {
      return { ok: false, outcome: 'error', message: 'Unknown entity type' };
    }
    const entity = isUuid(ref.id) ? await readEntity(actor, ref.type, ref.id) : null;
    if (!entity) return { ok: false, outcome: 'forbidden', message: 'Not readable' };
    return { ok: true, ref: { type: ref.type, id: ref.id }, entity };
  }

  return { hasType, gateEntity };
}

export type EntityReader = ReturnType<typeof createEntityReader>;
