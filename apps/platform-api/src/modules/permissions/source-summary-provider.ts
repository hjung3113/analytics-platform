// Provider interface for authorized permission-request source summaries.
// Outcome semantics:
// - returns a `PermissionSourceSummaryRecord`: readable (caller validates against wire schema)
// - returns `null`: not readable (missing, foreign-workspace, and refused stay indistinguishable)
// - throws: fault, rethrown to the caller (never swallowed as `null`)

import type { Tx } from '../../db/tx.js';
import type { ActorContext, CheckService } from './check-service.js';

export interface PermissionSourceSummaryRecord {
  type: string;
  id: string;
  display_id: string;
  status: string;
}

export interface PermissionSourceSummaryContext {
  tx: Tx;
  checkService: CheckService;
  actor: ActorContext;
}

export interface PermissionSourceSummaryProvider {
  readonly sourceType: string;
  /**
   * Resolves authorized navigation metadata for a permission request's source object.
   * - Readable: return `{ type, id, display_id, status }`.
   * - Not readable (missing, foreign workspace, or refused): return `null`. Missing and refused stay indistinguishable.
   * - Fault (unexpected error or invalid role level): throw; callers rethrow faults without mapping them to `null`.
   */
  readSummary(
    ctx: PermissionSourceSummaryContext,
    sourceId: string,
  ): Promise<PermissionSourceSummaryRecord | null>;
}

export type PermissionSourceSummaryRegistry = ReadonlyMap<string, PermissionSourceSummaryProvider>;

export function createSourceSummaryProviderRegistry(
  providers: readonly PermissionSourceSummaryProvider[],
): PermissionSourceSummaryRegistry {
  const registry = new Map<string, PermissionSourceSummaryProvider>();
  for (const provider of providers) {
    if (registry.has(provider.sourceType)) {
      throw new Error(`Duplicate permission source summary provider: ${provider.sourceType}`);
    }
    registry.set(provider.sourceType, provider);
  }
  return registry;
}
