import type { RecoveryCategory } from '@ap/feature-shared/core';
import type { Tx } from './tx.js';

// The recorder half of the recovery-command contract; its lock half is `recovery-command-lock.ts`. A command takes the
// recorder as a dependency. `modules/dashboard/recorder.ts` implements it.

export type RecoverySubject = {
  type:
    | 'voc'
    | 'finding'
    | 'task'
    | 'permission_request'
    | 'survey'
    | 'task_request'
    | 'voc_cluster'
    | 'survey_response';
  id: string;
};
export type RecoveryTruth = {
  category: RecoveryCategory;
  source_id: string;
  system_id: string | null;
  active: boolean;
  withdrawn: boolean;
};
export type RecoveryCapture = {
  workspaceId: string;
  subjects: RecoverySubject[];
  before: RecoveryTruth[];
};
export type RecoveryRecorder = {
  capture(tx: Tx, workspaceId: string, subjects: RecoverySubject[]): Promise<RecoveryCapture>;
  finish(
    tx: Tx,
    capture: RecoveryCapture,
    actorId: string | null,
    action: string | null,
  ): Promise<void>;
  discover(tx: Tx, workspaceId: string, subjects: RecoverySubject[]): Promise<void>;
};
