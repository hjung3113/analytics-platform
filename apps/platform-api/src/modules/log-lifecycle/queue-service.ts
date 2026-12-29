// The worker side of the validation request queue (#1445 d, ADR-0117 decisions 1-7): claim, heartbeat, result, fail.
// One transaction per call: row changes, the attempt, rule results and the `core.audit_log` row commit together. The
// caller (worker-routes.ts) has already judged that the call is a token call carrying `validation.worker`; each call runs
// through `workerWrite`, which judges the token again as the last statement of the transaction (#3431), so a revocation during
// any wait answers 401 and writes nothing.
//
// Lease rules (decision 4), in short:
//   * a call for the CURRENT attempt of a claimed request is accepted, even when the lease ran out and no claim call has
//     requeued it yet;
//   * a result / fail for the latest attempt of a request that was requeued (state `queued` / `expired`, attempt `lease_expired`) and
//     that nobody took meanwhile is accepted too: the work is kept, the request ends `succeeded` / `failed`;
//   * a heartbeat in that requeued state takes the lease back for the same attempt (request `claimed`, attempt `running`),
//     under the request row lock; a claim by another worker that got there first makes it `queue.lease_lost`;
//   * anything else (another attempt exists, the request is cancelled / finished, another worker's attempt) is
//     `queue.lease_lost`;
//   * a result whose digest differs from the stored one for the same attempt is `conflict.stale_write`.
// `queue.lease_lost` is a queue-local code answered by the route (409), not an entry of the shared error registry.

import { cleanText } from '@ap/feature-shared';
import { createAuditService } from '../core/audit/audit-service.js';
import type { Db } from '../../db/client.js';
import { HttpError } from '../../lib/errors.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import { parseWorkerIdentity } from './domain/worker-identity.js';
import { parseClaimFilter } from './domain/claim-filter.js';
import { type ParsedResult, parseResultBody } from './domain/result-payload.js';
import { isWithinRunWindow } from './domain/run-window.js';
import { computeVerdict } from './domain/verdict.js';
import type { Verdict } from './domain/request-states.js';
import {
  type AttemptRow,
  type RequestRow,
  claimNext,
  extendLease,
  finishAttemptFailed,
  finishAttemptSucceeded,
  finishRequest,
  getAttempt,
  getQueueSettings,
  insertRuleResults,
  lockRequest,
  reclaimLease,
  requeueExpiredLeases,
  subjectOf,
} from './repositories/queue-write.js';
import { countRuleResults } from './repositories/queue-read.js';
import type { SampleSet } from './domain/sample-set.js';
import { createDiagnosticService } from './diagnostic-service.js';
import { createOpinionService } from './opinion-service.js';
import { LeaseLostError } from './worker-refusals.js';
import { createWorkerWrite, type TokenWorkerCaller, untouched, type WorkerTokenCheck } from './worker-token.js';

export { LeaseLostError };

export interface WorkerCaller {
  workspaceId: string;
  actorId: string;
  tokenId: string | null;
}

export interface ClaimBody {
  request: {
    id: string;
    /** The Round of a Round request; null for a suite subject (ADR-0117 amendment): exactly one of `roundId` and `suiteRunItemId` is set. */
    roundId: string | null;
    suiteRunItemId: string | null;
    priority: number;
    immediate: boolean;
    engineProfileRef: string | null;
    requestDigest: string;
    attemptNo: number;
    maxAttempts: number;
    sampleSet: SampleSet;
    sampleManifestDigest: string;
    specPin: unknown;
  };
  attempt: { id: string; attemptNo: number };
  leaseExpiresAt: string;
}
export interface ResultBody {
  requestId: string;
  attemptNo: number;
  state: 'succeeded';
  verdict: Verdict;
  resultDigest: string;
  ruleCount: number;
}
export interface FailBody {
  requestId: string;
  attemptNo: number;
  state: 'failed';
}

export interface QueueServiceDeps {
  db: Db;
  /** Whether the worker's token is still active, read on the call's transaction. Required: a caller cannot skip the re-check. */
  tokenIsActive: WorkerTokenCheck;
  /** The clock of the run-window judgment only; leases use the database clock. */
  now?: () => Date;
}

const iso = (d: Date) => d.toISOString();
const invalidField = (path: (string | number)[], code: string) =>
  new HttpError('validation.failed', 'request body refused', { fields: [{ path, code }] });

export function createQueueService(deps: QueueServiceDeps) {
  const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);
  const now = deps.now ?? (() => new Date());
  // Every write below ends with the token judgment as its last statement (#3431); see `createWorkerWrite`.
  const workerWrite = createWorkerWrite(deps);

  /**
   * The request + attempt a heartbeat / result / fail names, locked; 404 when either is unknown, lease_lost for another worker's.
   * Object access needs no second look: `lockRequest` re-judged the Round owner after the request-row wait and holds it shared
   * until commit. The token is judged by `workerWrite` after the write (and before any of these refusals is answered).
   */
  async function locate(tx: Parameters<typeof lockRequest>[0], caller: TokenWorkerCaller, requestId: string, attemptNo: number) {
    const request = await lockRequest(tx, caller.workspaceId, requestId, caller, true);
    if (!request) throw new HttpError('not_found.record', 'validation request not found');
    const attempt = await getAttempt(tx, request.id, attemptNo);
    if (!attempt) throw new HttpError('not_found.record', 'attempt not found');
    if (attempt.workerActorId !== caller.actorId) throw new LeaseLostError('this attempt belongs to another worker');
    return { request, attempt };
  }

  const isCurrent = (request: RequestRow, attempt: AttemptRow) =>
    request.state === 'claimed' && request.attemptCount === attempt.attemptNo && attempt.outcome === 'running';
  /** The lease ran out, the request went back to the queue, and nobody has claimed it again. */
  const isLate = (request: RequestRow, attempt: AttemptRow) =>
    (request.state === 'queued' || request.state === 'expired') &&
    request.attemptCount === attempt.attemptNo && attempt.outcome === 'lease_expired';

  /** `body` is the claim body; the claim filter and worker metadata are judged before the transaction opens. */
  async function claim(caller: TokenWorkerCaller, body?: unknown): Promise<ClaimBody | null> {
    const parsed = parseClaimFilter(body);
    if (!parsed.ok) throw invalidField(parsed.field.path, parsed.field.code);
    const { filter } = parsed;
    const identity = parseWorkerIdentity(body);
    return workerWrite(caller, async (tx) => {
      const { candidates, expired } = await requeueExpiredLeases(tx, caller.workspaceId, caller);
      for (const e of expired) {
        await audit.record(tx, {
          workspace_id: caller.workspaceId,
          actor_id: caller.actorId,
          event_type: 'lifecycle.request.lease_expired',
          subject_type: 'execution_request',
          subject_id: e.requestId,
          summary: 'validation request lease expired',
          detail: { attemptNo: e.attemptNo, to: e.to },
        });
      }
      const settings = await getQueueSettings(tx, caller.workspaceId);
      const { candidate, claimed } = await claimNext(
        tx,
        caller.workspaceId,
        { actorId: caller.actorId, tokenId: caller.tokenId, ...identity },
        { windowOpen: isWithinRunWindow(settings.runWindow, now()), leaseSeconds: settings.leaseSeconds, filter },
      );
      // Both candidate reads are `skip locked` and found nothing: this poll wrote nothing and waited on nothing (#3431 F10). Any
      // other poll, including one that only expired a lease, is judged by `workerWrite`: a revoked token rolls the expiry back too.
      if (candidates === 0 && !candidate) return untouched(null);
      if (!claimed) return null;
      const { request, attempt, subject } = claimed;
      await audit.record(tx, {
        workspace_id: caller.workspaceId,
        actor_id: caller.actorId,
        event_type: 'lifecycle.request.claimed',
        subject_type: 'execution_request',
        subject_id: request.id,
        summary: 'validation request claimed',
        detail: { attemptNo: attempt.attemptNo, immediate: request.immediate },
      });
      const set = subject.sampleSet;
      return {
        request: {
          id: request.id,
          roundId: subject.roundId,
          suiteRunItemId: subject.suiteRunItemId,
          priority: request.priority,
          immediate: request.immediate,
          engineProfileRef: request.engineProfileRef,
          requestDigest: request.requestDigest,
          attemptNo: attempt.attemptNo,
          maxAttempts: request.maxAttempts,
          sampleSet: { files: [...set.files].sort((x, y) => x.order - y.order), sourceOwner: set.sourceOwner },
          sampleManifestDigest: subject.sampleManifestDigest,
          specPin: subject.specPin,
        },
        attempt: { id: attempt.id, attemptNo: attempt.attemptNo },
        leaseExpiresAt: iso(request.leaseExpiresAt as Date),
      };
    });
  }

  async function heartbeat(caller: TokenWorkerCaller, requestId: string, attemptNo: number): Promise<{ leaseExpiresAt: string }> {
    return workerWrite(caller, async (tx) => {
      const { request, attempt } = await locate(tx, caller, requestId, attemptNo);
      const settings = await getQueueSettings(tx, caller.workspaceId);
      if (request.state === 'queued' && isLate(request, attempt)) {
        // Decision 4: nobody took the request after the lease ran out, so the same attempt gets its lease back.
        const at = await reclaimLease(tx, request, attempt, settings.leaseSeconds);
        return { leaseExpiresAt: iso(at) };
      }
      if (!isCurrent(request, attempt)) throw new LeaseLostError();
      const at = await extendLease(tx, request.id, settings.leaseSeconds);
      return { leaseExpiresAt: iso(at) };
    });
  }

  async function submitResult(caller: TokenWorkerCaller, requestId: string, rawBody: unknown): Promise<ResultBody> {
    const attemptNo = (rawBody as { attemptNo?: unknown } | null)?.attemptNo;
    if (typeof attemptNo !== 'number' || !Number.isInteger(attemptNo) || attemptNo < 1) {
      throw invalidField(['attemptNo'], typeof attemptNo === 'undefined' ? 'required' : 'malformed');
    }
    return workerWrite(caller, async (tx) => {
      const { request, attempt } = await locate(tx, caller, requestId, attemptNo);
      const subject = await subjectOf(tx, caller.workspaceId, request, caller);
      if (!subject) throw new Error('execution request without a subject');
      const set = subject.sampleSet;
      const parsed = parseResultBody(rawBody, new Set(set.files.map((f) => f.fileRef)));
      if (!parsed.ok) throw new HttpError('validation.failed', 'result refused', { fields: parsed.errors.map((e) => ({ path: [...e.path], code: e.code })) });
      const result: ParsedResult = parsed.value;

      if (attempt.outcome === 'succeeded') {
        // Idempotent resend (decision 5): same digest = same answer, no new row; another digest = conflict.
        if (attempt.resultDigest !== result.resultDigest) {
          throw new HttpError('conflict.stale_write', 'this attempt already has a different result');
        }
        return {
          requestId: request.id,
          attemptNo,
          state: 'succeeded',
          verdict: attempt.verdict as Verdict,
          resultDigest: result.resultDigest,
          ruleCount: await countRuleResults(tx, attempt.id),
        };
      }
      if (attempt.outcome === 'failed') throw new HttpError('conflict.stale_write', 'this attempt already ended as failed');
      const late = isLate(request, attempt);
      if (!isCurrent(request, attempt) && !late) throw new LeaseLostError();

      const verdict = computeVerdict(result.results, result.inputManifestDigest === subject.sampleManifestDigest);
      const excerptCount = await insertRuleResults(tx, caller.workspaceId, attempt.id, result.results);
      await finishAttemptSucceeded(tx, attempt.id, {
        executorVersion: result.executorVersion,
        executorDigest: result.executorDigest,
        ruleSetRevision: result.ruleSetRevision,
        inputManifestDigest: result.inputManifestDigest,
        resultDigest: result.resultDigest,
        verdict,
        workerSummary: result.summary,
      });
      await finishRequest(tx, request.id, 'succeeded');
      await audit.record(tx, {
        workspace_id: caller.workspaceId,
        actor_id: caller.actorId,
        event_type: 'lifecycle.request.result_submitted',
        subject_type: 'execution_request',
        subject_id: request.id,
        summary: 'validation result submitted',
        detail: { attemptNo, verdict, ruleCount: result.results.length, excerptCount, late },
      });
      return { requestId: request.id, attemptNo, state: 'succeeded', verdict, resultDigest: result.resultDigest, ruleCount: result.results.length };
    });
  }

  async function fail(caller: TokenWorkerCaller, requestId: string, rawBody: unknown): Promise<FailBody> {
    const body = (rawBody ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(body)) if (key !== 'attemptNo' && key !== 'reason') throw invalidField([key], 'malformed');
    const attemptNo = body.attemptNo;
    if (typeof attemptNo !== 'number' || !Number.isInteger(attemptNo) || attemptNo < 1) {
      throw invalidField(['attemptNo'], attemptNo === undefined ? 'required' : 'malformed');
    }
    let summary: Record<string, unknown> | null = null;
    if (body.reason !== undefined && body.reason !== null) {
      if (typeof body.reason !== 'string') throw invalidField(['reason'], 'malformed');
      const { text: reason, secret } = cleanText(body.reason);
      if ([...reason].length > 500) throw invalidField(['reason'], 'too_long');
      if (secret) throw invalidField(['reason'], 'secret_detected');
      if (reason !== '') summary = { reason };
    }
    return workerWrite(caller, async (tx) => {
      const { request, attempt } = await locate(tx, caller, requestId, attemptNo);
      if (attempt.outcome === 'failed') return { requestId: request.id, attemptNo, state: 'failed' }; // resend: same answer
      if (attempt.outcome === 'succeeded') throw new HttpError('conflict.stale_write', 'this attempt already has a result');
      const late = isLate(request, attempt);
      if (!isCurrent(request, attempt) && !late) throw new LeaseLostError();
      await finishAttemptFailed(tx, attempt.id, summary);
      await finishRequest(tx, request.id, 'failed');
      await audit.record(tx, {
        workspace_id: caller.workspaceId,
        actor_id: caller.actorId,
        event_type: 'lifecycle.request.failed',
        subject_type: 'execution_request',
        subject_id: request.id,
        summary: 'validation attempt failed',
        detail: { attemptNo, late },
      });
      return { requestId: request.id, attemptNo, state: 'failed' };
    });
  }

  // Opinions on a succeeded attempt (#1778): their own service and axis; exposed here so the worker routes keep one handle.
  const recordOpinions = createOpinionService({ db: deps.db, tokenIsActive: deps.tokenIsActive }).record;
  const recordDiagnostics = createDiagnosticService({ db: deps.db, tokenIsActive: deps.tokenIsActive }).record;
  return { claim, heartbeat, submitResult, fail, recordOpinions, recordDiagnostics };
}

export type QueueService = ReturnType<typeof createQueueService>;
