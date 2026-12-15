import { z } from 'zod/v4';

// eslint-disable-next-line ap/no-relative-package-escape -- Emit the shared Round declaration beside the private runtime schemas.
export { ROUND_RESULT_SEND_ID, ROUND_RESULT_SEND_KEYS, type RoundResultSendInput, type RoundResultSendReceipt, ROUND_WORKSPACE_PARAMS, ROUND_WORKSPACE_ID, type RoundWorkspace } from '../../contracts/src/round-workspace.ts';

const uuid = z.guid();
const nullableText = z.string().nullable();
const natural = z.number().int().nonnegative();
const positive = z.number().int().positive();
const instant = z.iso.datetime({ offset: true });
const scaleRef = z.strictObject({ key: z.string(), label: nullableText });

export const roundResultSendInputSchema = z.strictObject({ roundId: uuid, recipient: z.string() });
export const roundResultSendReceiptSchema = z.strictObject({ roundId: uuid, eventId: uuid });

export const roundWorkspaceRequestSchema = z.strictObject({ projectId: uuid });

const roundLogFiles = z.strictObject({
  roundId: uuid, seq: positive,
  rows: z.array(z.strictObject({
    seq: positive, fileRef: z.string(), entryName: z.string(), attachmentId: uuid,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/), lineCount: natural, byteCount: natural,
    result: z.enum(['pending', 'pass', 'fail', 'unconfirmed']), deleted: z.boolean(),
    change: z.strictObject({ failDelta: z.number().int() }).nullable(),
    firstFailure: z.strictObject({ line: positive, ruleId: z.string() }).nullable(),
  })),
});

export const roundWorkspaceSchema = z.strictObject({
  project: z.strictObject({
    id: uuid, modelId: uuid, model: z.strictObject({ code: z.string(), name: z.string(), vendorName: z.string() }).nullable(),
    softwareId: uuid.nullable(), softwareLabel: nullableText, kind: z.string(), stage: z.string(),
    owner: z.strictObject({ id: uuid, displayName: z.string() }), targetDate: nullableText, version: z.string(),
    openRound: z.strictObject({ id: uuid, seq: positive }).nullable(),
    nextRoundSeq: positive.nullable().optional(),
    gateAvailability: z.strictObject({ allowed: z.boolean(), reasons: z.array(z.string()) }).nullable().optional(),
  }),
  materials: z.strictObject({ rows: z.array(z.strictObject({
    id: uuid, name: z.string(), sizeBytes: natural, mimeType: z.string(), uploadedByActorId: uuid, linkedAt: instant,
  })) }),
  rounds: z.array(z.strictObject({
    id: uuid, seq: positive, status: z.string(), stage: z.string(), sampleCount: natural,
    validation: nullableText, gateDecision: nullableText, roundLogFiles,
    resultSent: z.strictObject({ at: instant, recipient: z.string(), actorId: z.string().min(1) }).nullable().optional(),
    latestRequestCreatedAt: instant.nullable(),
    latestCompletedVerdict: nullableText.optional(),
    latestCompletedRequiredUnchecked: natural.nullable().optional(),
    latestCompletedRequiredUncheckedSubject: z.strictObject({ requestId: uuid, attemptId: uuid }).nullable().optional(),
    latestAttempt: z.strictObject({
      id: uuid, outcome: z.string(), verdict: nullableText, workerKind: nullableText, workerName: nullableText, executorVersion: nullableText,
      startedAt: instant, endedAt: instant.nullable(),
    }).nullable(),
    latestOpinions: z.array(z.strictObject({
      itemKey: z.string(), grade: scaleRef, mark: scaleRef.nullable(), hasNote: z.boolean(), at: instant, count: positive,
    })),
    vfSnapshot: z.strictObject({
      requestId: uuid, attemptId: uuid, verdictRevision: z.string(), itemCount: natural, pendingCount: natural, recordedAt: instant,
    }).nullable(),
    failureCount: natural,
    ruleChanges: z.array(z.strictObject({ ruleId: z.string(), failDelta: z.number().int() })).nullable(),
  })),
});
