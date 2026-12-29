import type { VocSeverity, VocSourceContext, VocTriageState } from '@ap/feature-shared/enums';
import type { RecoveryRecorder } from '../dashboard/recorder.js';
// apps/platform-api/src/modules/voc/service.ts
// VOC application service. Owns transactions, sanitization,
// FOR-UPDATE-guarded parent checks, INSERT, and audit emission per
// FO ADR-0008 + FO ADR-0019. Per apps/platform-api/AGENTS.md Layer Rules (#392), the
// `*Command` entry points own the transaction + idempotency frame; the
// Tx-aware functions are internals shared with cluster candidate-apply.

import type { Db } from '../../db/client.js';
import type { AuditService } from '../core/audit/audit-service.js';
import type { VocAuditEvent } from './audit-events.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import type { NotificationNotifier } from '../notifications/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { createVocCreateCommands } from './commands/create.js';
import { createVocEditDescriptionCommands } from './commands/edit-description.js';
import { createVocNoFollowUpCommands } from './commands/no-follow-up.js';
import { createVocUpdateTriageCommands } from './commands/update-triage.js';
import type { VocEmbeddingEnqueuer } from './embedding/enqueue.js';
import type { VocReadService } from './read-service.js';
import type { ReporterFacingStatus } from './transitions.js';
import type { RoleLevel, VocScreenContext } from '@ap/feature-shared';

export interface CreateVocActor {
  role_level?: RoleLevel;
  actor_id: string;
  workspace_id: string;
}

export interface VocEnvelope {
  default_resolved?: boolean;
  source_rule?:
    | 'explicit'
    | 'managed_system_owner'
    | 'analytics_area_owner'
    | 'workspace_fallback_queue';
  managed_system_id?: string;
  id: string;
  display_id: string;
  workspace_id: string;
  primary_managed_system_id: string;
  analytics_area_id?: string | null;
  reporter_id: string;
  title: string;
  description_rich_content: unknown;
  severity?: VocSeverity | null;
  reporter_facing_status: ReporterFacingStatus;
  triage_state: VocTriageState;
  owner_user_id?: string | null;
  owner_team_id?: string | null;
  source_context: VocSourceContext;
  trace_id?: string | null;
  screen_context?: VocScreenContext | null;
  created_at: string;
  updated_at: string;
  next_actions: never[];
  next_reporter_states: {
    allowed: ReporterFacingStatus[];
    forbidden: Partial<Record<ReporterFacingStatus, string>>;
  };
  permission_decisions: Record<string, never>;
}

export interface VocServiceDeps {
  recoveryRecorder?: RecoveryRecorder;
  db: Db;
  auditService: AuditService<VocAuditEvent>;
  checkService: CheckService;
  /**
   * #392 — required: the `*Command` entry points own the transaction +
   * idempotency frame (apps/platform-api AGENTS.md Layer Rules), so every
   * constructor must wire the core idempotency service.
   */
  idempotencyService: IdempotencyService;
  notify: NotificationNotifier;
  /** #1187 — decides whether the PATCH response is the full or the summary VOC projection. */
  vocReadService: Pick<VocReadService, 'resolveWriteResponseAccess' | 'composeDetailEnvelope'>;
  /**
   * #168 (FO ADR-0034 D6) — enqueue-on-write for VOC embeddings. Optional so
   * callers booted without pg-boss stay wired; absent means no enqueue, and
   * the cron backfill is the only ingestion path. Never allowed to fail a
   * write: see `embedding/enqueue.ts`.
   */
  embeddingEnqueuer?: VocEmbeddingEnqueuer;
}

export function createVocService(deps: VocServiceDeps) {
  const createCommands = createVocCreateCommands(deps);
  const updateCommands = createVocUpdateTriageCommands(deps);
  const editDescriptionCommands = createVocEditDescriptionCommands(deps);

  return {
    ...createVocNoFollowUpCommands(deps),
    createVoc: createCommands.createVoc,
    assertCreateOwnerOverride: createCommands.assertCreateOwnerOverride,
    listCreateTargets: createCommands.listCreateTargets,
    updateVoc: updateCommands.updateVoc,
    editVocDescription: editDescriptionCommands.editVocDescription,
    createVocCommand: createCommands.createVocCommand,
    updateVocCommand: updateCommands.updateVocCommand,
    editVocDescriptionCommand: editDescriptionCommands.editVocDescriptionCommand,
  };
}

export type VocService = ReturnType<typeof createVocService>;
