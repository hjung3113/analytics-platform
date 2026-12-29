// Dependency-leaf contract for platform entity reads (`getEntity` and `entityAudit`).
// Imports no other server module so callers and product adapters depend inward on this contract
// without introducing module-level cycles (eager or type-inclusive).
//
// Outcome semantics for `PlatformEntityReadProvider.read`:
// - returns a `PlatformEntity`: readable (caller projects only base fields plus declared `extraFields`)
// - returns `null`: not readable (missing, archived, and refused stay indistinguishable)
// - throws: fault, rethrown to the caller (never swallowed as not readable)

import type { RoleLevel } from '@ap/feature-shared/core';

import { HttpError } from '../../lib/errors.js';

export const PLATFORM_ENTITY_BASE_FIELDS = [
  'type',
  'id',
  'displayId',
  'title',
  'status',
] as const;

export type PlatformEntityBase = {
  type: string;
  id: string;
  displayId: string;
  title: string;
  status: string;
};

/** The `getEntity` projection: base identifiers, title and status plus kind-declared extra fields. */
export type PlatformEntity = PlatformEntityBase & Readonly<Record<string, unknown>>;

export interface PlatformEntityActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

export interface PlatformEntityReadProvider {
  readonly type: string;
  /**
   * Extra field names (beyond `PLATFORM_ENTITY_BASE_FIELDS`) permitted on the wire for this kind.
   * Order is preserved during projection; any other field returned by `read` is dropped.
   */
  readonly extraFields: readonly string[];
  /**
   * Resolves a single entity by UUID for `actor`.
   * - Readable: return the `PlatformEntity` projection.
   * - Not readable (missing, archived, or refused): return `null`. Missing and refused stay indistinguishable.
   * - Fault (unexpected error): throw; callers rethrow faults without mapping them to `null`.
   */
  read(actor: PlatformEntityActor, id: string): Promise<PlatformEntity | null>;
}

export type PlatformEntityReadProviderRegistry = ReadonlyMap<string, PlatformEntityReadProvider>;

const BASE_FIELD_SET = new Set<string>(PLATFORM_ENTITY_BASE_FIELDS);
const FORBIDDEN_EXTRA_FIELDS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export function createEntityReadProviderRegistry(
  providers: readonly PlatformEntityReadProvider[],
): PlatformEntityReadProviderRegistry {
  const registry = new Map<string, PlatformEntityReadProvider>();
  for (const provider of providers) {
    if (registry.has(provider.type)) {
      throw new Error(`Duplicate platform entity read provider: ${provider.type}`);
    }
    const extraFields = Object.freeze([...provider.extraFields]);
    registry.set(provider.type, {
      type: provider.type,
      extraFields,
      read: (actor, id) => provider.read(actor, id),
    });
  }
  return registry;
}

/** Projects only the base fields followed by the provider's declared extra fields (in declared order). */
export function projectPlatformEntity(
  entity: PlatformEntity,
  extraFields: readonly string[],
): PlatformEntity {
  const projected: Record<string, unknown> = {
    type: entity.type,
    id: entity.id,
    displayId: entity.displayId,
    title: entity.title,
    status: entity.status,
  };
  for (const field of extraFields) {
    if (BASE_FIELD_SET.has(field) || FORBIDDEN_EXTRA_FIELDS.has(field)) continue;
    if (Object.hasOwn(entity, field)) {
      projected[field] = entity[field];
    }
  }
  return projected as PlatformEntity;
}

/** A module refusing the read (missing or not permitted) is "not readable"; anything else is a fault. */
export function nullOnEntityReadRefusal(error: unknown): null {
  if (
    error instanceof HttpError &&
    (error.code.startsWith('not_found') || error.code === 'permission.denied')
  ) {
    return null;
  }
  throw error;
}
