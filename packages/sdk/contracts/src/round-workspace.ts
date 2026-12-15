export const ROUND_WORKSPACE_ID = 'logLifecycle.roundWorkspace';
export const ROUND_WORKSPACE_PARAMS = { projectId: true } as const;

export const ROUND_RESULT_SEND_ID = 'logLifecycle.roundResultSend';
export const ROUND_RESULT_SEND_KEYS = { roundId: true, recipient: true } as const;

export interface RoundResultSendInput {
  roundId: string;
  recipient: string;
}

export interface RoundResultSendReceipt {
  roundId: string;
  eventId: string;
}

export interface RoundResultSent {
  at: string;
  recipient: string;
  actorId: string;
}

export interface RoundWorkspaceRequest {
  projectId: string;
}

export interface RoundLogFilesSummary {
  roundId: string;
  seq: number;
  rows: {
    seq: number;
    fileRef: string;
    entryName: string;
    attachmentId: string;
    contentSha256: string;
    lineCount: number;
    byteCount: number;
    result: 'pending' | 'pass' | 'fail' | 'unconfirmed';
    deleted: boolean;
    change: { failDelta: number } | null;
    firstFailure: { line: number; ruleId: string } | null;
  }[];
}

export interface RoundWorkspace {
  project: {
    id: string;
    modelId: string;
    model: { code: string; name: string; vendorName: string } | null;
    softwareId: string | null;
    softwareLabel: string | null;
    kind: string;
    stage: string;
    owner: { id: string; displayName: string };
    targetDate: string | null;
    version: string;
    openRound: { id: string; seq: number } | null;
    /** Next Round sequence the server will allocate, for actors who can open Rounds; null otherwise. */
    nextRoundSeq?: number | null;
    /** Server readiness for any Gate decision on the visible open Round. */
    gateAvailability?: { allowed: boolean; reasons: string[] } | null;
  };
  materials: {
    rows: { id: string; name: string; sizeBytes: number; mimeType: string; uploadedByActorId: string; linkedAt: string }[];
  };
  rounds: {
    id: string;
    seq: number;
    status: string;
    stage: string;
    sampleCount: number;
    validation: string | null;
    gateDecision: string | null;
    roundLogFiles: RoundLogFilesSummary;
    /** Older servers may omit the field. */
    resultSent?: RoundResultSent | null;
    latestRequestCreatedAt: string | null;
    latestCompletedVerdict?: string | null;
    /** Required unchecked rules on the same attempt as latestCompletedVerdict. Null when unconfirmed. Older servers may omit it. */
    latestCompletedRequiredUnchecked?: number | null;
    latestCompletedRequiredUncheckedSubject?: { requestId: string; attemptId: string } | null;
    latestAttempt: {
      id: string;
      outcome: string;
      verdict: string | null;
      workerKind: string | null;
      workerName: string | null;
      executorVersion: string | null;
      startedAt: string;
      endedAt: string | null;
    } | null;
    latestOpinions: {
      itemKey: string;
      grade: { key: string; label: string | null };
      mark: { key: string; label: string | null } | null;
      hasNote: boolean;
      at: string;
      count: number;
    }[];
    vfSnapshot: { requestId: string; attemptId: string; verdictRevision: string; itemCount: number; pendingCount: number; recordedAt: string } | null;
    failureCount: number;
    ruleChanges: { ruleId: string; failDelta: number }[] | null;
  }[];
}
