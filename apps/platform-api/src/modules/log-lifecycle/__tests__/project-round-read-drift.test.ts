import type { OpenProjectStage, ProjectKind, ProjectStage, RoundStatus } from '@ap/feature-shared/enums';
import { expectTypeOf, it } from 'vitest';

import type { GateDecision, Project, Round, RoundDetail } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import type { lifecycleEndpoints } from '../lifecycle-endpoints.js';

type Read = ReturnType<typeof lifecycleEndpoints>[number];
type Reply<Name extends string> =
  Awaited<ReturnType<Extract<Read, { spec: { id: `logLifecycle.${Name}` } }>['handle']>>;
type Success<Name extends string> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];
type RoundState = { stage: OpenProjectStage; status: RoundStatus };

it('project detail produces the consumer project fields and permits hidden projects', () => {
  // The project projection omits the latest Gate decision basis by contract.
  type Consumer = Omit<Project, 'gate'>;
  expectTypeOf<Success<'projectDetail'>>().not.toBeNever();
  expectTypeOf<Success<'projectDetail'>>().toExtend<Consumer | null>();
  expectTypeOf<NonNullable<Success<'projectDetail'>>['stage']>().toEqualTypeOf<ProjectStage>();
  expectTypeOf<NonNullable<Success<'projectDetail'>>['kind']>().toEqualTypeOf<ProjectKind>();
  expectTypeOf<null>().toExtend<Success<'projectDetail'>>();
});

it('rounds produces the consumer list fields', () => {
  // The stored JSON spec pin is outside this state-typing slice.
  type Consumer = { rows: (Omit<Round, 'specPin'> & RoundState)[] };
  expectTypeOf<Success<'rounds'>>().not.toBeNever();
  expectTypeOf<Success<'rounds'>>().toExtend<Consumer>();
});

it('round detail produces the consumer fields including the ordered sample and permits hidden Rounds', () => {
  type Consumer = Omit<RoundDetail, 'specPin' | 'gateDecisions' | 'gateAvailability'> & RoundState;
  expectTypeOf<NonNullable<Success<'roundDetail'>>>().not.toBeNever();
  expectTypeOf<Success<'roundDetail'>>().toExtend<Consumer | null>();
  expectTypeOf<null>().toExtend<Success<'roundDetail'>>();
});

it('round detail produces Gate history and keeps absent exception details nullable', () => {
  type History = NonNullable<Success<'roundDetail'>>['gateDecisions'][number];
  expectTypeOf<History>().not.toBeAny();
  expectTypeOf<History>().toExtend<GateDecision & { roundId: string }>();
  expectTypeOf<History['decision']>().toEqualTypeOf<'approved' | 'rejected' | 'exception'>();
  expectTypeOf<History['fromStage']>().toEqualTypeOf<OpenProjectStage>();
  expectTypeOf<History['targetStage']>().toEqualTypeOf<'kickoff' | 'alpha' | 'beta' | 'completed'>();
  expectTypeOf<null>().toExtend<History['exception']>();
});

it('project detail carries the nullable latest Gate decision without its frozen basis', () => {
  type Latest = NonNullable<Success<'projectDetail'>>['gate']['latest'];
  expectTypeOf<Latest>().not.toBeAny();
  expectTypeOf<Latest>().toExtend<Omit<GateDecision, 'basis'> | null>();
  expectTypeOf<null>().toExtend<Latest>();
  expectTypeOf<NonNullable<Latest>>().not.toHaveProperty('basis');
});

it('round detail produces the body-free evidence locations', () => {
  type EvidenceRef = {
    seq: number;
    fileRef: string;
    line: number;
    fileSha256: string;
    note: string | null;
    status: 'match' | 'hash_mismatch' | 'unresolved';
    originKind: 'log_explorer';
    originId: string;
    handedOffBy: string;
    at: string;
  };
  expectTypeOf<NonNullable<Success<'roundDetail'>>['evidenceRefs'][number]>().toEqualTypeOf<EvidenceRef>();
});

it('round evidence produces only the manual attachment fields or null', () => {
  type Evidence = {
    rows: { id: string; name: string; sizeBytes: number; mimeType: string; uploadedByActorId: string; linkedAt: string }[];
  };
  expectTypeOf<Success<'roundEvidence'>>().toEqualTypeOf<Evidence | null>();
});
