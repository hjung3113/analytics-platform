// triage-types.ts — triage input/output/snapshot types (issue #481).

import type { VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';

export interface TriageConfirmInput {
  kind: 'confirm' | 'finding';
  vocId: string;
  ifMatch: string;
  severity: string | null;
  ownerUserId: string | null;
  ownerTeamId: string | null;
  analyticsAreaId: string | null;
}

export interface TriageSkipInput {
  kind: 'skip';
  vocId: string;
  ifMatch: string;
}

export type TriageInput = TriageConfirmInput | TriageSkipInput;

export interface TriageFullOutput {
  id: string;
  display_id?: VocListItem['display_id'];
  title?: VocListItem['title'];
  primary_managed_system_id?: VocListItem['primary_managed_system_id'];
  reporter_id?: VocListItem['reporter_id'];
  severity?: VocListItem['severity'];
  analytics_area_id?: VocListItem['analytics_area_id'];
  owner_user_id?: VocListItem['owner_user_id'];
  owner_team_id?: VocListItem['owner_team_id'];
  reporter_facing_status?: VocListItem['reporter_facing_status'];
  triage_state: VocListItem['triage_state'];
  source_context?: VocListItem['source_context'];
  created_at?: VocListItem['created_at'];
  updated_at: VocListItem['updated_at'];
}

// #1187: a writer who lost voc.read mid-flow gets the read-matrix summary, which
// carries no triage_state or updated_at.
export type TriageOutput = TriageFullOutput | VocSummaryEnvelope;

export function isTriageFullOutput(output: unknown): output is TriageFullOutput {
  return (
    typeof output === 'object' &&
    output !== null &&
    'updated_at' in output &&
    typeof output.updated_at === 'string'
  );
}

// Snapshot type for the undo compensate path — captures the prior field values
// so the compensating PATCH can restore the VOC to its original state.
interface TriageSnapshotFields {
  vocId: string;
  ifMatch: string;
  // Prior values for compensate payload
  severity: string | null;
  ownerUserId: string | null;
  ownerTeamId: string | null;
  analyticsAreaId: string | null;
}

export type TriageSnapshot = TriageSnapshotFields &
  (
    | {
        wasConfirm: true;
        triageState: VocListItem['triage_state'];
        reviewPostponedAt: string | null;
      }
    | { wasConfirm: false }
  );
