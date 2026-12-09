import { describe, expect, it } from 'vitest';
import { bootstrapHttpAdapter } from '../index.js';
import { bootstrapBody, json, server } from './test-support.js';

describe('optional grantablePermissions snapshot', () => {
  it.each([undefined, [], ['platform:view', 'console:access']])('parses the additive field %j', async (grantablePermissions) => {
    const body = bootstrapBody();
    const source = server(() => json({ ...body, session: { ...body.session, ...(grantablePermissions ? { grantablePermissions } : {}) } }));
    const result = await bootstrapHttpAdapter({ fetch: source.fetch });
    expect(result.kind).toBe('ready');
    if (result.kind === 'ready') expect(result.adapter.session().grantablePermissions).toEqual(grantablePermissions);
  });
  it.each([null, {}, 'platform:view', [1], ['platform:view', null]])('refuses a malformed grantablePermissions %j', async (grantablePermissions) => {
    const body = bootstrapBody();
    const source = server(() => json({ ...body, session: { ...body.session, grantablePermissions } }));
    expect((await bootstrapHttpAdapter({ fetch: source.fetch })).kind).toBe('unavailable');
  });
});
