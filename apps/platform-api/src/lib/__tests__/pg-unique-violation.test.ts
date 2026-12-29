// Database errors as Drizzle hands them out: the driver's error is the `cause` of a wrapper whose message holds the
// statement and its parameters (#4701).
import { DrizzleQueryError } from 'drizzle-orm/errors';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { describe, expect, it } from 'vitest';

import { isTriggerActorMismatchError } from '../../modules/voc/conversation/frame.js';
import { errorCode } from '../../modules/log-knowledge/repositories/search-index.js';
import { databaseFailureLine } from '../db-failure-line.js';
import { errorFields, withJobLogging } from '../job-log.js';
import { errLogSerializer } from '../logger.js';
import { databaseErrorFields, driverError, isDeadlock, isUniqueViolation, pgError } from '../pg-unique-violation.js';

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
    // A transport code of five letters is not a SQLSTATE and does not hide a real one below it.
    expect(pgError(driver('EPIPE'))).toBeNull();
    expect(pgError(new Error('own', { cause: Object.assign(driver('EPIPE'), { cause: driver('40P01') }) }))?.code).toBe('40P01');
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

  const VALUE = 'synthetic-value';
  const refused = () =>
    Object.assign(new pg.DatabaseError(`refused ${VALUE}`, 0, 'error'), {
      code: '23503', constraint: 'a_fk', table: 'a', detail: `Key (b)=(${VALUE}) is not present`, where: VALUE, hint: VALUE,
    });
  const silent = { info() {}, warn() {}, error() {} };
  it.each([
    ['wrapped by Drizzle', 'DrizzleQueryError', () => wrapped(refused(), VALUE)],
    ['as the driver threw it', 'DatabaseError', refused],
    ['as the cause of another error', 'Error', () => new Error(`step ${VALUE}`, { cause: wrapped(refused(), VALUE) })],
    ['nested in an AggregateError', 'AggregateError', () => new AggregateError([new Error('first'), new Error('x', { cause: new AggregateError([wrapped(refused(), VALUE)]) })], VALUE)],
  ])('stores only the allowed fields of a database error as the job output: %s', async (_name, type, error) => {
    // pg-boss's own `fail`, which serializes what a handler threw, over a database that only records the parameters.
    let output: unknown;
    const executeSql = async (_text: string, values?: unknown[]) => {
      if (values?.length === 3) output = values[2];
      return { rows: [{ name: 'q', table: 'job_common', count: '1' }] };
    };
    const boss = new PgBoss({ db: { executeSql }, migrate: false, createSchema: false, supervise: false, schedule: false });
    const thrown = await withJobLogging(silent, 'q', async () => { throw error(); })([]).then(() => null, (e: unknown) => e);
    expect(thrown).toBeInstanceOf(Error);
    await boss.fail('q', 'job-1', thrown as Error);

    expect(output).toEqual({ name: 'Error', message: 'database query failed', type, code: '23503', constraint: 'a_fk', table: 'a' });
  });

  it.each(['E2BIG', 'AB123'])('leaves an error that no driver made as it is, though its code %s has the shape of a SQLSTATE', async (code) => {
    const own = Object.assign(new Error('own text'), { code });
    expect(databaseErrorFields(own)).toBeNull();
    expect(databaseFailureLine('seed', own)).toBeNull();
    expect(errLogSerializer(own)).toMatchObject({ type: 'Error', message: 'own text', code });
    await expect(withJobLogging(silent, 'q', async () => { throw own; })([])).rejects.toBe(own);
  });

  const selfReferencing = () => {
    const wrapper = wrapped(new Error('replaced below'));
    wrapper.cause = wrapper;
    return wrapper;
  };
  const longChain = () => {
    let error: Error = refused();
    for (let i = 0; i < 20_000; i += 1) error = new Error('step', { cause: error });
    return error;
  };
  it.each([
    ['a wrapper that is its own cause', selfReferencing, { type: 'DrizzleQueryError' }],
    ['a long chain of causes', longChain, { type: 'Error', code: '23503', constraint: 'a_fk', table: 'a' }],
  ])('ends on %s', (_name, error, fields) => {
    expect(databaseErrorFields(error())).toEqual(fields);
  });

  it('judges a trigger refusal by the server message, never by a parameter that quotes it', () => {
    const text = 'voc_reporter_reply_actor_must_be_reporter';
    expect(isTriggerActorMismatchError(wrapped(driver('P0001', {}, text)))).toBe(true);
    expect(isTriggerActorMismatchError(wrapped(driver('23503'), text))).toBe(false);
  });
});
