import type { apiResponseSchema } from '@ap/contract-schemas';
import type { z } from 'zod/v4';
import type { Tx } from '../../db/tx.js';
import type { PlatformActor } from '../platform-port/permissions.js';

export type EndpointOutcome = 'ok' | 'empty' | 'error' | 'forbidden' | 'too_large' | 'timeout';
type QueryRecovery = NonNullable<z.output<ReturnType<typeof apiResponseSchema>>['recovery']>;

export interface EndpointResult<T, Outcome extends EndpointOutcome = EndpointOutcome> {
  /** Internal read count, including rows discarded by Scope enforcement; never serialized. */
  rowsRead?: number;
  /** Internal: envelope upstream already returned the validated columnar block; never serialized. */
  preColumnar?: true;
  outcome: Outcome;
  data: T;
  /** One per kind the endpoint declares (06 §19); the module owns them. Default `[]`. */
  assessments?: readonly unknown[];
  /** Mart trust, or `null` for a non-mart source. Default `null`. */
  trust?: unknown;
  message?: string;
  recovery?: QueryRecovery;
}

export interface ActionHandlerResult<T> {
  data: T;
  /** Version after the write; required for `concurrency: 'version'`. */
  version: string | null;
  /** Checks authority for inputs resolved during the write, inside the shared final judgment. Throw to refuse. */
  beforeCommit?: (actor: PlatformActor, tx: Tx) => Promise<void>;
}

/** Erasure at the dispatch boundary, also used by legacy handler annotations during migration. */
export type UntypedEndpointResult = EndpointResult<unknown>;
export type UntypedActionHandlerResult = ActionHandlerResult<unknown>;
