import { randomUuidV4, type GroupMember, type Result, type SavedViewDraft, type SavedViewKey, type SavedViewStore } from '@ap/contracts';
import type { Answer } from '../answers.js';
import { commandGeneration, plainCall, TransportError, type CallContext } from '../calls/calls.js';
import { isSavedViewCommand, responseGuards, withinCommandBounds, type SavedViewOp } from './guards.js';

/** ADR-0099 section 3: one strict command endpoint; the actor is the cookie session and is never on the wire. */
export const SAVED_VIEW_COMMANDS_PATH = '/api/v1/platform/saved-views/commands';

/** One local view offered to the server by `importLocal` (ADR-0099 section 4). */
export type SavedViewImportRow = { legacyKey: string; draft: SavedViewDraft };
export type SavedViewImportCommand = {
  importToken: string;
  rows: readonly SavedViewImportRow[];
  defaults: readonly { key: { menuId: string | null }; legacyKey: string }[];
};
export type SavedViewImportRowResult =
  | { legacyKey: string; status: 'imported' | 'already_imported'; id: string }
  | { legacyKey: string; status: 'rejected'; reason: 'invalid' | 'forbidden' | 'unavailable'; detail?: string };
export type SavedViewImportOutcome = { results: readonly SavedViewImportRowResult[]; defaults: readonly { key: { menuId: string | null }; legacyKey: string; id: string }[] };
/** Not a `SavedViewStore` method: browser-local rows are an http-adapter/app concern, never part of the port. */
export type ImportLocal = (command: SavedViewImportCommand) => Promise<Result<SavedViewImportOutcome>>;

const unavailable: Result<never> = { ok: false, reason: 'unavailable' };
const MALFORMED = 'http_422';

type Sent = { value: unknown; correlationId: string };
type Settled = { ok: true; sent: Sent } | { ok: false; error: unknown };
const settle = (sending: Promise<Sent>): Promise<Settled> =>
  sending.then((sent) => ({ ok: true, sent }), (error: unknown) => ({ ok: false, error }));

function legacyResendBody(op: SavedViewOp, fields: Record<string, unknown>): Record<string, unknown> | null {
  if (fields['idempotencyKey'] === undefined) return null;
  if (op === 'remove' && fields['expectedVersion'] === undefined) return { id: fields['id'] };
  if (op === 'save') return { draft: fields['draft'] };
  return null;
}

/** Builds the HTTP `SavedViewStore` and `importLocal` on the adapter's own transport, session and CSRF token. */
export function createHttpSavedViews(context: CallContext): { store: SavedViewStore; importLocal: ImportLocal } {
  const actor = (): string => context.store.session().user.id;

  /** Sends one command with the current CSRF token (reads included). Resolves the guarded value or rejects with a TransportError. */
  async function post(op: SavedViewOp, fields: Record<string, unknown>, signal?: AbortSignal, presentation?: { personPresentation: true }): Promise<Sent> {
    const body = { version: 1, op, ...fields };
    if (!isSavedViewCommand(body)) throw new TransportError(withinCommandBounds(body) ? 'invalid_command' : 'command_too_large', '');
    const canRetryLegacy = legacyResendBody(op, fields) !== null;
    const reply = await plainCall(context, { method: 'POST', path: SAVED_VIEW_COMMANDS_PATH, body }, {
      csrf: true, signal,
      ...(presentation && { headers: { 'X-AP-Person-Presentation': '1' } }),
      ...(canRetryLegacy ? { commandSchemaRejectionMessage: 'invalid saved view command' } : {}),
    });
    const answer: Answer = responseGuards[op];
    if (!answer(reply.value)) throw new TransportError('invalid_response', reply.correlationId);
    return { value: answer.pick(reply.value), correlationId: reply.correlationId };
  }

  /**
   * #3290: an outcome (reply or failure, a 422 included) that crossed a session change — confirmed loss, session
   * revision or CSRF rotation — belongs to the old session and becomes `session_expired`. Successful saves have
   * a separate receipt path. Check at the last await so the public promise settles against the current session.
   */
  function sameSession(generation: number, outcome: Settled): unknown {
    if (context.store.generation() !== generation) {
      const correlationId = outcome.ok ? outcome.sent.correlationId : outcome.error instanceof TransportError ? outcome.error.correlationId : '';
      throw new TransportError('session_expired', correlationId);
    }
    if (!outcome.ok) throw outcome.error;
    return outcome.sent.value;
  }

  /** Reads reject a sanitized TransportError; a request for another actor's key never leaves the browser, nor any request after confirmed loss. */
  async function read<T>(key: Pick<SavedViewKey, 'userId'> | null, op: SavedViewOp, fields: Record<string, unknown>, empty: T, signal?: AbortSignal, presentation?: { personPresentation: true }): Promise<T> {
    if (key && key.userId !== actor()) return empty;
    const generation = commandGeneration(context);
    const outcome = await settle(post(op, fields, signal, presentation));
    return sameSession(generation, outcome) as T;
  }

  /** Mutations never reject. 422 (the server refused the body) is `invalid`, except an initial keyed `save` non-schema 422 which is `unavailable`; every other failure leaves the effect unknown: `unavailable`. */
  async function write<T>(op: SavedViewOp, fields: Record<string, unknown>, key: SavedViewKey | null = null, presentation?: { personPresentation: true }): Promise<Result<T>> {
    const sender = actor();
    if (key && key.userId !== sender) return { ok: false, reason: 'forbidden' };
    const generation = context.store.generation();
    if (generation === null) return unavailable;
    const keyedSave = op === 'save' && fields['idempotencyKey'] !== undefined;
    let resent = false;
    try {
      const body = op === 'remove' && fields['idempotencyKey'] === undefined
        ? { ...fields, idempotencyKey: randomUuidV4() } : fields;
      const fallback = legacyResendBody(op, body);
      let outcome = await settle(post(op, body, undefined, presentation));
      // The previous strict v1 route rejects the extra key before executing the command.
      if (fallback !== null && !outcome.ok && outcome.error instanceof TransportError
        && outcome.error.code === 'command_schema_rejected' && context.store.generation() === generation) {
        resent = true;
        outcome = await settle(post(op, fallback, undefined, presentation));
      }
      if ((op === 'save' || op === 'update') && outcome.ok) {
        // The command-specific guard in post has already validated this result.
        const result = outcome.sent.value as Result<T>;
        if (result.ok) return context.store.confirmsActor(sender) ? result : unavailable;
      }
      return sameSession(generation, outcome) as Result<T>;
    } catch (error) {
      if (error instanceof TransportError) {
        if (error.code === MALFORMED) {
          if (keyedSave && !resent) return unavailable;
          return { ok: false, reason: 'invalid', detail: 'malformed' };
        }
        if (error.code === 'command_too_large' || error.code === 'invalid_command') return { ok: false, reason: 'invalid', detail: error.code };
      }
      return unavailable;
    }
  }
  const wireKey = (key: SavedViewKey) => ({ menuId: key.menuId, ...(key.kind === undefined ? {} : { kind: key.kind }) });

  const store: SavedViewStore = {
    list: (key) => read(key, 'list', { key: wireKey(key) }, []),
    listMyMenus: (userId) => read({ userId }, 'listMyMenus', {}, []),
    get: (id) => read(null, 'get', { id }, null),
    save: (draft, opts) => write('save', opts?.idempotencyKey === undefined ? { draft } : { draft, idempotencyKey: opts.idempotencyKey }),
    update: (id, patch, opts) => write('update', { id, patch, expectedVersion: opts.expectedVersion }),
    remove: (id, opts) => write('remove', { id, ...opts }),
    restore: (id, opts) => write('restore', { id, ...opts }),
    setDefault: (key, id) => write('setDefault', { key: wireKey(key), id }, key),
    getDefaultId: (key) => read(key, 'getDefaultId', { key: wireKey(key) }, null),
    setVisibility: (id, visibility, opts) => write('setVisibility', { id, visibility, expectedVersion: opts.expectedVersion }),
    requestOfficial: (id, opts) => write('requestOfficial', { id, expectedVersion: opts.expectedVersion }),
    withdraw: (id, opts) => write('withdraw', { id, expectedVersion: opts.expectedVersion }),
    decide: (id, decision, note, opts) => write('decide', { id, decision, ...(note === undefined ? {} : { note }), expectedVersion: opts.expectedVersion }),
    revoke: (id, opts) => write('revoke', { id, expectedVersion: opts.expectedVersion }),
    listApprovalRequests: (key) => read(key, 'listApprovalRequests', { key: wireKey(key) }, []),
    listGroups: options => read(null, 'listGroups', {}, [], undefined, options),
    createGroup: (input, options) => write('createGroup', { name: input.name, memberIds: input.memberIds }, null, options),
    updateGroup: (id, patch, options) => write('updateGroup', { id, patch }, null, options),
    searchPeople: (query, signal, options) => read<readonly GroupMember[]>(null, 'searchPeople', { query }, [], signal, options),
  };

  const importLocal: ImportLocal = (command) => write<SavedViewImportOutcome>('importLocal', { importToken: command.importToken, rows: command.rows, defaults: command.defaults });
  return { store, importLocal };
}
