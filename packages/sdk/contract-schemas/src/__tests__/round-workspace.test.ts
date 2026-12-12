import type { RoundWorkspace, RoundWorkspaceRequest } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod/v4';

import validationFileReadQuery from '../../schemas/validationFileReadQuery.json' with { type: 'json' };
import { validationFileReadQuerySchema } from '../validation-queue.ts';
import { type roundWorkspaceRequestSchema, roundWorkspaceSchema } from '../round-workspace.ts';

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

it.each([
  [{}, true],
  [{ nextRoundSeq: null }, true],
  [{ nextRoundSeq: 2 }, true],
  [{ nextRoundSeq: 0 }, false],
] as const)('validates the optional Round forecast %j', (forecast, expected) => {
  const id = '10000000-0000-4000-8000-000000000001';
  const project = { id, modelId: id, model: null, softwareId: null, softwareLabel: null, kind: 'new',
    stage: 'kickoff', owner: { id, displayName: 'Owner' }, targetDate: null, version: '1', openRound: null };
  expect(roundWorkspaceSchema.shape.project.safeParse({ ...project, ...forecast }).success).toBe(expected);
});
