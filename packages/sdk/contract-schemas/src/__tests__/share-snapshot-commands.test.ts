import { describe, expect, it } from 'vitest';
import { SHARE_SNAPSHOT_ID_PATTERN } from '@ap/contracts';
import { toJsonSchema } from '../export.ts';
import { shareSnapshotCommandSchema, shareSnapshotResponseSchemas } from '../index.ts';

describe('share snapshot wire contract', () => {
  it('emits the exact port ID pattern in open, revoke and successful issue', () => {
    const id = { pattern: SHARE_SNAPSHOT_ID_PATTERN.source };
    expect(toJsonSchema(shareSnapshotCommandSchema)).toMatchObject({
      anyOf: expect.arrayContaining(['open', 'revoke'].map(op => expect.objectContaining({
        properties: expect.objectContaining({ op: expect.objectContaining({ const: op }), id: expect.objectContaining(id) }),
      }))),
    });
    expect(toJsonSchema(shareSnapshotResponseSchemas.issue)).toMatchObject({
      anyOf: expect.arrayContaining([expect.objectContaining({
        properties: expect.objectContaining({
          ok: expect.objectContaining({ const: true }),
          value: expect.objectContaining({ properties: expect.objectContaining({ id: expect.objectContaining(id) }) }),
        }),
      })]),
    });
  });

  it.each(['0123456789AbCdEf', '0123456789AbCdE', '/123456789AbCdEf', '0123456789AbCdEf\n'])('binds the wire id to the port pattern (%j)', id => {
    expect(shareSnapshotCommandSchema.safeParse({ version: 1, op: 'open', id }).success).toBe(SHARE_SNAPSHOT_ID_PATTERN.test(id));
  });

  it('refuses client-supplied identity and unknown command versions', () => {
    const command = { version: 1, op: 'issue', input: { menuId: 'report', href: '/report?v=1' } };
    expect(shareSnapshotCommandSchema.safeParse(command).success).toBe(true);
    expect(shareSnapshotCommandSchema.safeParse({ ...command, ownerId: 'forged' }).success).toBe(false);
    expect(shareSnapshotCommandSchema.safeParse({ ...command, version: 2 }).success).toBe(false);
  });

  it('accepts just the generic unavailable envelope for an open failure', () => {
    const unavailable = { ok: false, reason: 'unavailable' };
    const open = shareSnapshotResponseSchemas.open;
    expect(open.safeParse(unavailable).success).toBe(true);
    expect(open.safeParse({ ...unavailable, reason: 'forbidden' }).success).toBe(false);
    expect(open.safeParse({ ...unavailable, detail: 'revoked' }).success).toBe(false);
  });
});
