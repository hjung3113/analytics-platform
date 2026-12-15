import type { OpenProjectStage, ProjectKind, ProjectStage, RoundStatus } from '@ap/feature-shared/enums';
import { expectTypeOf, it } from 'vitest';

import type { Project, Round, RoundDetail } from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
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
