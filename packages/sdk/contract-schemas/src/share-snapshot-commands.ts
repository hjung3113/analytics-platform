import { z } from 'zod/v4';
import { resultSchema } from './result.ts';

const version = z.literal(1);
// @ap/contracts owns SHARE_SNAPSHOT_ID_PATTERN. The wire test checks the exact emitted pattern.
const id = z.string().regex(/^[0-9A-Za-z]{16}$/);
const instant = z.number().int().nonnegative();
// The store validates the href shape and byte bound so malformed hrefs can return the domain's invalid result.
const input = { menuId: z.string(), href: z.string() };

export const shareSnapshotCommandSchema = z.discriminatedUnion('op', [
  z.strictObject({ version, op: z.literal('issue'), input: z.strictObject(input) }),
  z.strictObject({ version, op: z.literal('open'), id }),
  z.strictObject({ version, op: z.literal('revoke'), id }),
]);
export type ShareSnapshotCommand = z.infer<typeof shareSnapshotCommandSchema>;
export type ShareSnapshotOp = ShareSnapshotCommand['op'];

export const shareSnapshotResponseSchemas = {
  issue: resultSchema(z.strictObject({ id, expiresAt: instant })),
  open: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), value: z.strictObject({ ...input, issuedAt: instant, expiresAt: instant }) }),
    z.strictObject({ ok: z.literal(false), reason: z.literal('unavailable') }),
  ]),
  revoke: resultSchema(z.null()),
} as const satisfies Record<ShareSnapshotOp, z.ZodType>;
