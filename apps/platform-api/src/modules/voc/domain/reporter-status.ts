import type { ReporterFacingStatus } from '@ap/feature-shared/enums';

export interface ReporterStateOptions {
  allowed: ReporterFacingStatus[];
  forbidden: Partial<Record<ReporterFacingStatus, string>>;
}

export function reporterStateOptions(
  rows: readonly {
    fromStatus: ReporterFacingStatus;
    toStatus: ReporterFacingStatus;
    allowed: boolean;
    forbiddenReason: string | null;
  }[],
): ReporterStateOptions {
  const allowed: ReporterFacingStatus[] = [];
  const forbidden: ReporterStateOptions['forbidden'] = {};
  for (const row of rows) {
    if (row.allowed) {
      allowed.push(row.toStatus);
    } else if (row.forbiddenReason) {
      forbidden[row.toStatus] = row.forbiddenReason;
    } else {
      // The transition table CHECK constraints require a reason for forbidden rows.
      throw new Error(
        `reporter_facing_status_transitions row violates CHECK: from=${row.fromStatus} to=${row.toStatus} allowed=${row.allowed} reason=${row.forbiddenReason ?? 'null'}`,
      );
    }
  }
  return { allowed, forbidden };
}

export function canSkipPublicUpdate(current: ReporterFacingStatus, next: ReporterFacingStatus): boolean {
  return next !== current;
}

export function judgeReporterStatusTransition(
  current: ReporterFacingStatus,
  next: ReporterFacingStatus,
  transitions: ReporterStateOptions,
) {
  if (next === current) return { kind: 'unchanged' } as const;
  if (transitions.allowed.includes(next)) return { kind: 'change' } as const;
  if (next in transitions.forbidden) {
    return { kind: 'forbidden', reason: transitions.forbidden[next] } as const;
  }
  return { kind: 'unknown' } as const;
}
