// Final delivery authorization decision for `logExplorer.handoffCheck` (#4038 C1).
// Authorization is as of the start of the delivery decision, which performs only bounded authority reads;
// a change committed after that instant may not be reflected.
import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { viewerOf } from '../log-knowledge/index.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import type { HandoffDeps, InvestigationDeps } from './deps.js';

export type HandoffDeliveryVerdict = 'allow' | 'aborted' | 'forbidden' | 'source_forbidden' | 'source_unavailable';

export interface HandoffDeliveryInput {
  db: InvestigationDeps['db'];
  actor: PlatformActor;
  sourceOwner: string;
  roundId: string | null;
  requireInvestigate?: boolean;
  signal?: AbortSignal | undefined;
  sessionActive?: (() => Promise<boolean>) | undefined;
  currentActor: (tx: Tx, actor: PlatformActor) => Promise<PlatformActor | null>;
  canHandoff: (actor: PlatformActor, tx: Tx) => Promise<boolean>;
  canInvestigate?: ((actor: PlatformActor, tx: Tx) => Promise<boolean>) | undefined;
  tokenIsActive?: HandoffDeps['tokenIsActive'] | undefined;
  sourceOwnerAccess: HandoffDeps['sourceOwnerAccess'];
  lifecycleRead: InvestigationDeps['lifecycleRead'];
}

export async function decideHandoffDelivery(input: HandoffDeliveryInput): Promise<HandoffDeliveryVerdict> {
  if (input.signal?.aborted) return 'aborted';
  const auth = currentAuthContext();
  const checkToken = input.tokenIsActive;
  if (auth.kind === 'token' && !checkToken) {
    throw new HttpError('auth.token_invalid', 'API token is not valid');
  }
  if (auth.kind !== 'token' && input.sessionActive && !(await input.sessionActive())) {
    throw new HttpError('auth.session_invalid', 'session not active');
  }
  const readDbAuthority = async (tx: Tx): Promise<
    | { kind: 'ok'; actor: PlatformActor; sourceOwner: string }
    | { kind: 'forbidden' | 'source_unavailable' }
  > => {
    if (auth.kind === 'token' && (!checkToken || !(await checkToken(auth.tokenId, tx)))) {
      throw new HttpError('auth.token_invalid', 'API token is not valid');
    }
    const freshActor = await input.currentActor(tx, input.actor);
    if (!freshActor || !(await input.canHandoff(freshActor, tx))) return { kind: 'forbidden' };
    if (input.requireInvestigate && (!input.canInvestigate || !(await input.canInvestigate(freshActor, tx)))) {
      return { kind: 'forbidden' };
    }
    if (input.roundId) {
      const currentRound = await input.lifecycleRead.getRoundSampleSet(tx, freshActor.workspace_id, input.roundId, viewerOf(freshActor));
      if (!currentRound) return { kind: 'source_unavailable' };
      return { kind: 'ok', actor: freshActor, sourceOwner: currentRound.sourceOwner };
    }
    return { kind: 'ok', actor: freshActor, sourceOwner: input.sourceOwner };
  };
  const dbVerdict = await input.db.transaction(readDbAuthority, {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
  if (dbVerdict.kind !== 'ok') return dbVerdict.kind;
  if (!(await input.sourceOwnerAccess.allows(dbVerdict.actor, input.sourceOwner))) return 'source_forbidden';
  if (
    dbVerdict.sourceOwner !== input.sourceOwner
    && !(await input.sourceOwnerAccess.allows(dbVerdict.actor, dbVerdict.sourceOwner))
  ) {
    return 'source_forbidden';
  }
  if (input.signal?.aborted) return 'aborted';
  return 'allow';
}
