// Database errors as Drizzle hands them out: the driver's error is the `cause` of a wrapper whose message holds the
// statement and its parameters (#4701).
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';

import { isTriggerActorMismatchError } from '../../modules/voc/conversation/frame.js';
import { errorCode } from '../../modules/log-knowledge/repositories/search-index.js';
import { errorFields, withJobLogging } from '../job-log.js';
import { driverError, isDeadlock, isUniqueViolation, pgError } from '../pg-unique-violation.js';

const driver = (code: string, extra: Record<string, unknown> = {}, message = 'refused by the server') =>
  Object.assign(new Error(message), { code, ...extra });
const wrapped = (cause: Error, param = 'synthetic') => new DrizzleQueryError('select $1', [param], cause);

describe('reading a wrapped database error', () => {
  it('finds the SQLSTATE and the constraint behind the wrapper', () => {
    const error = wrapped(driver('23505', { constraint: 'a_uq' }));
    expect(pgError(error)).toMatchObject({ code: '23505', constraint: 'a_uq', message: 'refused by the server' });
    expect(isUniqueViolation(error)).toBe(true);
    expect(isUniqueViolation(error, 'a_uq')).toBe(true);
    expect(isUniqueViolation(error, 'b_uq')).toBe(false);
    expect(isUniqueViolation(wrapped(driver('23514')))).toBe(false);
    expect(isDeadlock(wrapped(driver('40P01')))).toBe(true);
  });

  it('gives back what the driver threw, also without a SQLSTATE, and leaves other errors alone', () => {
    const refused = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    expect(driverError(wrapped(refused))).toBe(refused);
    const own = new Error('own', { cause: refused });
    expect(driverError(own)).toBe(own);
  });

  it('keeps the SQLSTATE in the job fields and in the search outbox code', () => {
    expect(errorFields(wrapped(driver('57014')))).toEqual({ err_name: 'Error', err_code: '57014' });
    expect(errorCode(wrapped(driver('40P01')))).toBe('pg_40P01');
  });

  it("hands pg-boss the driver's error, without the statement and its parameters", async () => {
    const cause = driver('57014');
    const log = { info() {}, warn() {}, error() {} };
    await expect(withJobLogging(log, 'q', async () => { throw wrapped(cause); })([])).rejects.toBe(cause);
  });

  it('judges a trigger refusal by the server message, never by a parameter that quotes it', () => {
    const text = 'voc_reporter_reply_actor_must_be_reporter';
    expect(isTriggerActorMismatchError(wrapped(driver('P0001', {}, text)))).toBe(true);
    expect(isTriggerActorMismatchError(wrapped(driver('23503'), text))).toBe(false);
  });
});
