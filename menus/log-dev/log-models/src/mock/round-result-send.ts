import { isRecord, isUuid, randomUuidV4, type FieldError, type RoundResultSent } from '@ap/contracts';
import { MockActionInvalid, MockActionNotFound, personRef, type RoleId } from '@ap/mock-server';

import { parseResultRecipient } from '../endpoints';
import { events, LIFECYCLE_PEOPLE, projects, requests, visibleMockLogRound } from './fixtures';
import { mockRoundVfSnapshot } from './vf-review/model';

type Params = Record<string, unknown>;
type TimedAttempt = { id: string; startedAt: string };

export const mockLatestAttemptOrder = (a: TimedAttempt, b: TimedAttempt) =>
  Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id);

export function mockRoundResultSendTargetVisible({ roundId }: Params, actor: RoleId) {
  return typeof roundId !== 'string' || !isUuid(roundId) || Boolean(visibleMockLogRound(roundId, actor));
}

export function validateMockRoundResultSend({ roundId, recipient }: Params): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof roundId !== 'string') errors.push({ path: ['roundId'], code: 'required' });
  else if (!isUuid(roundId)) errors.push({ path: ['roundId'], code: 'malformed' });
  const parsed = parseResultRecipient(recipient);
  if ('code' in parsed) errors.push({ path: ['recipient'], code: parsed.code });
  return errors;
}

export function sendMockRoundResult(input: Params, actor: RoleId) {
  const round = visibleMockLogRound(input.roundId, actor);
  const project = projects.find(p => p.id === round?.projectId);
  if (!round || !project) throw new MockActionNotFound();
  if (project.stage === 'cancelled') throw new MockActionInvalid([{ path: ['roundId'], code: 'project_cancelled' }]);
  const parsed = parseResultRecipient(input.recipient);
  if ('code' in parsed) throw new MockActionInvalid([{ path: ['recipient'], code: parsed.code }]);
  const attempt = requests.filter(request => request.roundId === round.id).flatMap(request => request.attempts)
    .sort(mockLatestAttemptOrder)[0];
  const gate = [...round.gateDecisions]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id))[0];
  const summaryRef = {
    attemptId: attempt?.id ?? null, verdict: attempt?.verdict ?? null, gateDecisionId: gate?.id ?? null,
    verdictRevision: mockRoundVfSnapshot(round.id)?.verdictRevision ?? null,
  };
  const eventId = randomUuidV4();
  events.push({
    id: eventId, projectId: project.id, kind: 'result_sent', actor: personRef(LIFECYCLE_PEOPLE, actor),
    at: new Date().toISOString(), before: {}, reason: null,
    after: { roundId: round.id, recipient: parsed.text, summaryRef },
  });
  return { data: { roundId: round.id, eventId }, version: null };
}

export function latestMockRoundSend(projectId: string, roundId: string): RoundResultSent | null {
  const event = [...events].reverse().find(e => e.projectId === projectId && e.kind === 'result_sent'
    && isRecord(e.after) && e.after.roundId === roundId);
  if (!event || !isRecord(event.after) || typeof event.after.recipient !== 'string') return null;
  return { at: event.at, recipient: event.after.recipient, actorId: event.actor.id };
}
