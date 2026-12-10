import { validRoundLogPreviewParams, type RoundLogEntryPreview, type RoundLogEntryPreviewRequest } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod/v4';

import inspectionArtifact from '../../schemas/logArchiveInspection.json';
import uploadedFileArtifact from '../../schemas/uploadedFile.json';
import responseArtifact from '../../schemas/roundLogEntryPreview.json';
import requestArtifact from '../../schemas/roundLogEntryPreviewRequest.json';
import { roundLogEntryPreviewRequestSchema, roundLogEntryPreviewSchema } from '../round-log-entry-preview.ts';
// eslint-disable-next-line ap/no-relative-package-escape -- Check the private intake validator used by both builds.
import { validLogArchiveEntryName } from '../../../contracts/src/adapter/log-archive.ts';
import { logArchiveEntrySchema } from '../service-ports.ts';
import { matchesJsonSchema } from './json-schema-assertions';

it('agrees with the mock on citation window bounds and the request and response wire types', () => {
  const roundId = '8d619fa9-39f6-4088-89b6-d8ba44851228';
  const params = { roundId, fileRef: '8000fd55-9380-43fb-8072-23d42247487e#path/one#2.log', line: 1, limit: 500 };
  for (const [candidate, valid] of [
    [params, true], [{ ...params, limit: 501 }, false], [{ ...params, line: 0 }, false],
    [{ ...params, fileRef: params.fileRef.replace('path/', '../') }, false],
  ] as const) {
    expect(roundLogEntryPreviewRequestSchema.safeParse(candidate).success).toBe(valid);
    expect(validRoundLogPreviewParams(candidate)).toBe(valid);
  }
  expectTypeOf<z.infer<typeof roundLogEntryPreviewRequestSchema>>().toEqualTypeOf<RoundLogEntryPreviewRequest>();
  expectTypeOf<z.infer<typeof roundLogEntryPreviewSchema>>().toEqualTypeOf<RoundLogEntryPreview>();
});

const nameCases = [
  ['BMP at limit', 'x'.repeat(987), true],
  ['BMP over limit', 'x'.repeat(988), false],
  ['supplementary at limit', '😀'.repeat(987), true],
  ['supplementary over limit', '😀'.repeat(988), false],
  ['494 supplementary characters', '😀'.repeat(494), true],
] as const;

it('applies the same fileRef structure and code-point cap in runtime and release artifacts', () => {
  const roundId = '8d619fa9-39f6-4088-89b6-d8ba44851228';
  const attachmentId = '8000FD55-9380-43FB-8072-23D42247487E';
  const bounds = { line: 1, limit: 1 };
  const preview = {
    sha256: 'ab'.repeat(32), lineCount: 1, rows: [{ row: 1, cells: ['one'] }], nextFrom: null,
    truncated: { columns: false, cells: false }, encodingReplaced: false,
  };
  for (const [fileRef, valid] of [
    [`${attachmentId}#path/항목#2.log`, true],
    ...nameCases.map(([, name, valid]) => [`${attachmentId}#${name}`, valid] as const),
    ['', false],
    [`${attachmentId}#`, false],
    [`${attachmentId}/one.log`, false],
    [`invalid#one.log`, false],
    [`${attachmentId}#/one.log`, false],
    [`${attachmentId}#C:one.log`, false],
    [`${attachmentId}#path/../one.log`, false],
    [`${attachmentId}#path/.`, false],
    [`${attachmentId}#path\\one.log`, false],
    [`${attachmentId}#one\u0000.log`, false],
    [`${attachmentId}#one.log\u2028`, false],
  ] as const) {
    const params = { roundId, fileRef, ...bounds };
    const response = { fileRef, ...preview };
    expect(validRoundLogPreviewParams(params), fileRef).toBe(valid);
    expect(roundLogEntryPreviewRequestSchema.safeParse(params).success, fileRef).toBe(valid);
    expect(roundLogEntryPreviewSchema.safeParse(response).success, fileRef).toBe(valid);
    expect(matchesJsonSchema(requestArtifact, params), fileRef).toBe(valid);
    expect(matchesJsonSchema(responseArtifact, response), fileRef).toBe(valid);
  }
  expect(requestArtifact.properties.fileRef.maxLength).toBe(1024);
  expect(responseArtifact.properties.fileRef.maxLength).toBe(1024);
});

it('applies the same archive entry name cap at intake and in both receipt artifacts', () => {
  const inspected = inspectionArtifact.anyOf.find(branch => branch.properties.entries)?.properties.entries?.items;
  const uploaded = uploadedFileArtifact.properties.archiveEntries.items;
  expect(inspected).toBeDefined();
  for (const [label, name, valid] of nameCases) {
    const entry = { name, order: 1, sha256: 'ab'.repeat(32), lineCount: 1, inflatedBytes: 3 };
    expect(validLogArchiveEntryName(name), `intake: ${label}`).toBe(valid);
    expect(logArchiveEntrySchema.safeParse(entry).success, `runtime receipt: ${label}`).toBe(valid);
    expect(matchesJsonSchema(inspected!, entry), `inspection artifact: ${label}`).toBe(valid);
    expect(matchesJsonSchema(uploaded, entry), `upload artifact: ${label}`).toBe(valid);
  }
});
