import type { Db } from '../../db/client.js';
import type { AuditService } from '../core/audit/audit-service.js';
import type { FindingAuditEvent } from './audit-events.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import type { RecoveryRecorder } from '../dashboard/recorder.js';
import type { EntityLinksService } from '../entity-links/service.js';
import type { CheckService } from '../permissions/check-service.js';
import type { OutcomeRecoveryRecorder } from '../surveys/recovery-presentation.js';
import { createFindingComments } from './comments.js';
import { createFindingCreation } from './creation.js';
import { createFindingEvidence } from './evidence.js';
import { createFindingRecord } from './record.js';
import type { RoleLevel } from '@ap/feature-shared';

export interface FindingsActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

export interface FindingsServiceDeps {
  recoveryRecorder?: RecoveryRecorder;
  outcomeRecoveryRecorder?: OutcomeRecoveryRecorder;
  db: Db;
  auditService: AuditService<FindingAuditEvent | 'entity_link.created'>;
  checkService: CheckService;
  idempotencyService: IdempotencyService;
  entityLinksService: EntityLinksService;
}

export function createFindingsService(deps: FindingsServiceDeps) {
  return {
    ...createFindingCreation(deps),
    ...createFindingComments(deps),
    ...createFindingEvidence(deps),
    ...createFindingRecord(deps),
  };
}

export type FindingsService = ReturnType<typeof createFindingsService>;
