export const RECOVERY_IDENTITY_STATES = ['active', 'resolved', 'withdrawn'] as const;
export type RecoveryIdentityState = (typeof RECOVERY_IDENTITY_STATES)[number];

export const RECOVERY_OUTCOMES = ['resolved', 'withdrawn'] as const;
export type RecoveryOutcome = (typeof RECOVERY_OUTCOMES)[number];

export const RECOVERY_EVIDENCE_TYPES = ['command', 'observation'] as const;
export type RecoveryEvidence = (typeof RECOVERY_EVIDENCE_TYPES)[number];

export const RECOVERY_PRESENTATION_STATES = ['visible', 'snoozed', 'muted'] as const;
export type RecoveryPresentationState = (typeof RECOVERY_PRESENTATION_STATES)[number];
