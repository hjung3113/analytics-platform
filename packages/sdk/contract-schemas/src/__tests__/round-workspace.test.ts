import type { RoundWorkspace, RoundWorkspaceRequest } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod/v4';

import roundWorkspaceJson from '../../schemas/roundWorkspace.json' with { type: 'json' };
import validationFileReadQuery from '../../schemas/validationFileReadQuery.json' with { type: 'json' };
import { validationFileReadQuerySchema } from '../validation-queue.ts';
import { type roundWorkspaceRequestSchema, roundWorkspaceSchema } from '../round-workspace.ts';

const id = '10000000-0000-4000-8000-000000000001';
const project = { id, modelId: id, model: null, softwareId: null, softwareLabel: null, kind: 'new',
  stage: 'kickoff', owner: { id, displayName: 'Owner' }, targetDate: null, version: '1', openRound: null };
const round = {
  id, seq: 1, status: 'open', stage: 'kickoff', sampleCount: 0, validation: null, gateDecision: null,
  roundLogFiles: { roundId: id, seq: 1, rows: [] }, latestRequestCreatedAt: null, latestAttempt: null,
  latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null,
} satisfies RoundWorkspace['rounds'][number];
const workspace = { project, materials: { rows: [] }, rounds: [round] } satisfies RoundWorkspace;
const field = 'latestCompletedRequiredUnchecked';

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
  expect(roundWorkspaceSchema.shape.project.safeParse({ ...project, ...forecast }).success).toBe(expected);
});

it('keeps an omitted required-unchecked count absent in the parsed workspace', () => {
  const [parsed] = roundWorkspaceSchema.parse(workspace).rounds;
  expect(parsed).toBeDefined();
  expect(parsed).not.toHaveProperty(field);
});

it.each([null, 0, 3])('preserves the required-unchecked count %j in the parsed workspace', count => {
  const [parsed] = roundWorkspaceSchema.parse({
    ...workspace, rounds: [{ ...round, [field]: count }],
  }).rounds;
  expect(parsed).toHaveProperty(field, count);
});

it.each([[-1], [1.5], ['3']] as const)('rejects the required-unchecked count %j in the workspace parser', count => {
  const result = roundWorkspaceSchema.safeParse({ ...workspace, rounds: [{ ...round, [field]: count }] });
  expect(result.success).toBe(false);
  expect(result.error?.issues).toEqual([expect.objectContaining({ path: ['rounds', 0, field] })]);
});

it('exports the required-unchecked count as an optional nullable nonnegative integer', () => {
  const row = roundWorkspaceJson.properties.rounds.items;
  expect(row.required).not.toContain(field);
  expect(row.properties[field]).toEqual({ anyOf: [
    expect.objectContaining({ type: 'integer', minimum: 0 }), { type: 'null' },
  ] });
});

it('validates the optional nullable required-unchecked subject as a UUID pair', () => {
  const schema = roundWorkspaceSchema.shape.rounds.element;
  const subject = { requestId: id, attemptId: id };
  expect(schema.parse({ ...round, latestCompletedRequiredUncheckedSubject: subject }))
    .toHaveProperty('latestCompletedRequiredUncheckedSubject', subject);
  expect(schema.parse({ ...round, latestCompletedRequiredUncheckedSubject: null }))
    .toHaveProperty('latestCompletedRequiredUncheckedSubject', null);
  expect(schema.safeParse({ ...round, latestCompletedRequiredUncheckedSubject: { requestId: id } }).success).toBe(false);
  expect(schema.safeParse({ ...round, latestCompletedRequiredUncheckedSubject: { ...subject, attemptId: 'invalid' } }).success).toBe(false);
});
