import { expect, it } from 'vitest';
import { REASON_MAX, validateLifecycleInput } from '../domain/lifecycle-input.js';

it.each([
  ['missing reason', {}, ['kickoff', 'reason'], 'required'],
  ['blank reason', { reason: '   ' }, ['kickoff', 'reason'], 'required'],
  ['overlong reason', { reason: 'a'.repeat(REASON_MAX + 1) }, ['kickoff', 'reason'], 'too_long'],
  ['unknown key', { reason: 'Start', toStage: 'alpha' }, ['kickoff'], 'unexpected_field'],
] as const)('refuses projectCreate kickoff with %s', (_label, kickoff, path, code) => {
  const id = '0f52faa9-0a48-4841-bd69-9ac276f7dd72';
  expect(validateLifecycleInput('projectCreate', { modelId: id, ownerActorId: id, kind: 'new', kickoff })).toEqual([{ path, code }]);
});

it.each([0, -1, 1.5, '1', null])('refuses malformed expectedRoundSeq %j', (expectedRoundSeq) => {
  const id = '0f52faa9-0a48-4841-bd69-9ac276f7dd72';
  expect(validateLifecycleInput('roundOpen', { projectId: id, logUploads: { attachmentIds: [id] }, expectedRoundSeq }))
    .toEqual([{ path: ['expectedRoundSeq'], code: 'malformed' }]);
});
