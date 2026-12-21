// Provider interface for platform entity reads (`getEntity` and `entityAudit`).
// Outcome semantics:
// - returns a `PlatformEntity`: readable
// - returns `null`: not readable (missing, archived, and refused stay indistinguishable)
// - throws: fault, rethrown to the caller (never swallowed as not readable)

import type { RoleLevel } from '@ap/feature-shared';

import { HttpError } from '../../lib/errors.js';

/** The `getEntity` projection: identifiers, title and status fields only (no free text beyond the title). */
export type PlatformEntity = {
  type: string;
  id: string;
  displayId: string;
  title: string;
  status: string;
} & Readonly<Record<string, unknown>>;

export interface PlatformEntityActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

export interface PlatformEntityReadProvider {
  readonly type: string;
  /**
   * Resolves a single entity by UUID for `actor`.
   * - Readable: return the `PlatformEntity` projection.
   * - Not readable (missing, archived, or refused): return `null`. Missing and refused stay indistinguishable.
   * - Fault (unexpected error): throw; callers rethrow faults without mapping them to `null`.
   */
  read(actor: PlatformEntityActor, id: string): Promise<PlatformEntity | null>;
}

export type PlatformEntityReadProviderRegistry = ReadonlyMap<string, PlatformEntityReadProvider>;

export function createEntityReadProviderRegistry(
  providers: readonly PlatformEntityReadProvider[],
): PlatformEntityReadProviderRegistry {
  const registry = new Map<string, PlatformEntityReadProvider>();
  for (const provider of providers) {
    if (registry.has(provider.type)) {
      throw new Error(`Duplicate platform entity read provider: ${provider.type}`);
    }
    registry.set(provider.type, provider);
  }
  return registry;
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
