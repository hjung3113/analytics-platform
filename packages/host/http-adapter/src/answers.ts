import { isRecord, RESULT_FAILURE_REASONS } from '@ap/contracts';

// One rule for what a newer server adds to an answer (#3246, contract §8): an unknown key is dropped, everything else is
// refused. `strict` in saved-views/guards.ts is the other rule: commands, and what a person saved.

export type Guard = (value: unknown) => boolean;

/**
 * Checks an answer, then hands on its declared keys only. The check alone lets unknown keys pass, so a caller returns
 * `pick(value)`, never the value it checked. `pick` takes a checked value and does not change it.
 */
export type Answer<T = unknown> = ((value: unknown) => value is T) & { pick(value: T): T };

export const answer = <T>(check: Guard, pick: (value: T) => T): Answer<T> => Object.assign((value: unknown): value is T => check(value), { pick });
const isAnswer = (guard: Guard): guard is Answer => 'pick' in guard;
const pickWith = (guard: Guard, value: unknown): unknown => (isAnswer(guard) ? guard.pick(value) : value);

/** An answer object. A plain guard's value (a scalar, or a saved part the guard already closed) is handed on as it is. Optional keys may be absent or `undefined`; `where` is a rule across the declared keys. */
export function shape<T extends object>(required: Record<string, Guard>, optional: Record<string, Guard> = {}, where?: Guard): Answer<T> {
  const requiredFields = Object.entries(required);
  const optionalFields = Object.entries(optional);
  const fields = new Map([...requiredFields, ...optionalFields]);
  return answer<T>(
    (value) => isRecord(value)
      && requiredFields.every(([key, guard]) => guard(value[key]))
      && optionalFields.every(([key, guard]) => value[key] === undefined || guard(value[key]))
      && (where === undefined || where(value)),
    (value) => {
      const picked: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        const guard = fields.get(key);
        if (guard) picked[key] = child === undefined ? child : pickWith(guard, child);
      }
      return picked as T;
    },
  );
}

/** The value of `tag` alone names the member, before any key is dropped: an answer never passes as another member. */
export function union<T extends object>(tag: string, members: readonly (readonly [unknown, Guard])[]): Answer<T> {
  const byTag = new Map(members);
  const memberOf = (value: unknown) => (isRecord(value) ? byTag.get(value[tag]) : undefined);
  return answer<T>(
    (value) => memberOf(value)?.(value) ?? false,
    (value) => {
      const member = memberOf(value);
      return member ? (pickWith(member, value) as T) : value;
    },
  );
}

export const nullable = <T>(guard: Guard): Answer<T | null> =>
  answer<T | null>((value) => value === null || guard(value), (value) => (value === null ? null : (pickWith(guard, value) as T)));

export const arrayOf = <T>(guard: Guard): Answer<readonly T[]> =>
  answer<readonly T[]>((value) => Array.isArray(value) && value.every((item) => guard(item)), (value) => (isAnswer(guard) ? value.map((item) => guard.pick(item) as T) : value));

/** `Result<T>` by `ok`. A command with fewer refusals than the port names its own. */
export const result = <T extends { ok: boolean }>(value: Guard, reasons: readonly string[] = RESULT_FAILURE_REASONS, failureOptions: Record<string, Guard> = { detail: (v) => typeof v === 'string' }): Answer<T> =>
  union<T>('ok', [
    [true, shape({ ok: (v) => v === true, value })],
    [false, shape({ ok: (v) => v === false, reason: (v) => typeof v === 'string' && reasons.includes(v) }, failureOptions)],
  ]);
