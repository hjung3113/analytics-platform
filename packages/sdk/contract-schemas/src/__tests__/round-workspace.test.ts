import type { RoundWorkspace, RoundWorkspaceRequest } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod/v4';

import validationFileReadQuery from '../../schemas/validationFileReadQuery.json' with { type: 'json' };
import { validationFileReadQuerySchema } from '../validation-queue.ts';
import type { roundWorkspaceRequestSchema, roundWorkspaceSchema } from '../round-workspace.ts';

it('matches the SDK workspace types', () => {
  expectTypeOf<z.infer<typeof roundWorkspaceRequestSchema>>().toEqualTypeOf<RoundWorkspaceRequest>();
  expectTypeOf<z.infer<typeof roundWorkspaceSchema>>().toEqualTypeOf<RoundWorkspace>();
});

it('agrees with the emitted worker file-read query on extra keys', () => {
  const query = { attemptNo: '1', extra: '1' };
  expect(validationFileReadQuery.additionalProperties).toBe(false);
  expect(validationFileReadQuerySchema.safeParse(query)).toMatchObject({
    success: false,
    error: { issues: [{ code: 'unrecognized_keys', keys: ['extra'] }] },
  });
});
