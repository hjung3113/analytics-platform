import type { RoundLogFileList } from '@ap/contracts';
import type { OpenProjectStage, ProjectKind, ProjectStage, RoundStatus } from '@ap/feature-shared/enums';
import { expectTypeOf, it } from 'vitest';

import type {
  GateDecision, Project, Round, RoundDetail,
  roundLogEntryPreviewEndpoint as menuRoundLogEntryPreview,
  roundLogInspectEndpoint as menuRoundLogInspect,
} from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import type { lifecycleEndpoints } from '../lifecycle-endpoints.js';
import type { roundLogEntryPreviewEndpoint } from '../round-log-entry-preview.js';
import type { roundLogInspectEndpoint } from '../round-log-inspect.js';

type Read = ReturnType<typeof lifecycleEndpoints>[number];
type Reply<Name extends string> =
  Awaited<ReturnType<Extract<Read, { spec: { id: `logLifecycle.${Name}` } }>['handle']>>;
type Success<Name extends string> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];
type RoundState = { stage: OpenProjectStage; status: RoundStatus };
type GateFields = {
  id: string;
  roundId: string;
  fromStage: OpenProjectStage;
  targetStage: 'kickoff' | 'alpha' | 'beta' | 'completed';
  decision: 'approved' | 'rejected' | 'exception';
  reason: string;
  selfApproved: boolean;
  decidedBy: { id: string; displayName: string };
  at: string;
  basisSummary: { attemptCount: number; decisiveVerdict: string | null; evidenceLinkCount: number };
};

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
  expectTypeOf<History>().toExtend<GateDecision>();
  expectTypeOf<Omit<History, 'basis' | 'exception'>>().toEqualTypeOf<GateFields>();
  expectTypeOf<History['basis']>().toBeUnknown();
  expectTypeOf<Exclude<History['exception'], null>>().toEqualTypeOf<Exclude<GateDecision['exception'], null>>();
  expectTypeOf<null>().toExtend<History['exception']>();
});

it('project detail carries the nullable latest Gate decision without its frozen basis', () => {
  type Gate = NonNullable<Success<'projectDetail'>>['gate'];
  type Latest = Gate['latest'];
  type Visible = Exclude<Latest, null>;
  expectTypeOf<Omit<Gate, 'latest'>>().toEqualTypeOf<{ decidedOnLatestRound: boolean; decisionCount: number }>();
  expectTypeOf<Omit<Visible, 'exception'>>().toEqualTypeOf<GateFields>();
  expectTypeOf<Exclude<Visible['exception'], null>>().toEqualTypeOf<Exclude<GateDecision['exception'], null>>();
  expectTypeOf<null>().toExtend<Visible['exception']>();
  expectTypeOf<null>().toExtend<Latest>();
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

it('inspects staged logs with the menu’s accepted and refused manifest rows', () => {
  type Reply = Awaited<ReturnType<ReturnType<typeof roundLogInspectEndpoint>['handle']>>;
  type Inspection = Extract<Reply, { outcome: 'ok' }>['data'];
  type MenuInspection = NonNullable<(typeof menuRoundLogInspect)['_types']>['data'];
  type Row = MenuInspection['rows'][number];
  type Accepted = Omit<Extract<Row, { ok: true }>, never>;
  type Refused = Extract<Row, { ok: false }>;
  expectTypeOf<Inspection>().toEqualTypeOf<{ rows: (Accepted | Refused)[] }>();
});

it('previews the pinned log entry with the menu’s window or a missing target', () => {
  type Reply = Awaited<ReturnType<ReturnType<typeof roundLogEntryPreviewEndpoint>['handle']>>;
  type MenuWindow = NonNullable<(typeof menuRoundLogEntryPreview)['_types']>['data'];
  // The refusal helper uses the shared outcome table and always carries null data.
  expectTypeOf<Extract<Reply, { outcome: 'ok' }>['data']>().toEqualTypeOf<NonNullable<MenuWindow>>();
  expectTypeOf<Reply['data']>().toEqualTypeOf<MenuWindow>();
  expectTypeOf<Extract<Reply, { outcome: 'forbidden' }>['data']>().toEqualTypeOf<null>();
});

it('lists the menu’s attached-log rows or null for a missing or hidden Round', () => {
  expectTypeOf<Success<'roundLogFiles'>>().toEqualTypeOf<RoundLogFileList | null>();
});
