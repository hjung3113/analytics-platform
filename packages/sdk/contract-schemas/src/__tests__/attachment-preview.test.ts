import { describe, expect, it } from 'vitest';
import attachmentPreviewRequestArtifact from '../../schemas/attachmentPreviewRequest.json';
import attachmentPreviewArtifact from '../../schemas/attachmentPreview.json';
import { matchesJsonSchema } from './json-schema-assertions';
import { attachmentPreviewRequestSchema, attachmentPreviewSchema } from '../index.ts';

const request = { attachmentId: 'a-1', from: 42, limit: 500 };
const row = { row: 42, cells: ['event'] };
const response = {
  attachmentId: request.attachmentId,
  sha256: 'ab'.repeat(32),
  format: 'text',
  encoding: 'utf-8',
  encodingReplaced: false,
  delimiter: 'tab',
  sheets: [],
  sheet: null,
  rows: [row],
  nextFrom: 43,
  truncated: { columns: false, cells: false },
};

describe('attachmentPreviewRequestSchema', () => {
  it('accepts a preview window and the available overrides', () => {
    expect(attachmentPreviewRequestSchema.parse(request)).toEqual(request);
    const withOverrides = { ...request, sheet: 'Sheet 1', encoding: 'cp949', delimiter: 'comma' };
    expect(attachmentPreviewRequestSchema.parse(withOverrides)).toEqual(withOverrides);
    // A detected BOM encoding goes back as it came.
    const bom = { ...request, encoding: 'utf-8-bom' };
    expect(attachmentPreviewRequestSchema.parse(bom)).toEqual(bom);
  });

  it.each([
    ['unknown key', { unknown: true }],
    ['row zero', { from: 0 }],
    ['501-row limit', { limit: 501 }],
  ])('rejects %s', (_label, override) => {
    expect(attachmentPreviewRequestSchema.safeParse({ ...request, ...override }).success).toBe(false);
  });
});

describe('attachmentPreviewSchema', () => {
  it('rejects a sheet list on a text preview in both Zod and the generated JSON schema', () => {
    const sheetPreview = { ...response, format: 'sheet', sheets: [{ name: 'Sheet 1' }], encoding: null, delimiter: null, sheet: 'Sheet 1' };
    const invalid = { ...response, sheets: sheetPreview.sheets };
    expect(attachmentPreviewSchema.safeParse(invalid).success).toBe(false);
    expect(matchesJsonSchema(attachmentPreviewArtifact, invalid)).toBe(false);
    expect(matchesJsonSchema(attachmentPreviewArtifact, response)).toBe(true);
    expect(matchesJsonSchema(attachmentPreviewArtifact, sheetPreview)).toBe(true);
  });

  it('preserves source row numbers for text and sheet previews', () => {
    expect(attachmentPreviewSchema.parse(response)).toEqual(response);
    const sheet = { ...response, format: 'sheet', encoding: null, delimiter: null, sheets: [{ name: 'Sheet 1' }], sheet: 'Sheet 1' };
    const last = { ...response, nextFrom: null };
    expect(attachmentPreviewSchema.parse(last)).toEqual(last);
    expect(matchesJsonSchema(attachmentPreviewArtifact, last)).toBe(true);
    expect(matchesJsonSchema(attachmentPreviewArtifact, sheet)).toBe(true);
    expect(attachmentPreviewSchema.parse(sheet)).toEqual(sheet);
  });

  it.each([
    ['unknown key', { unknown: true }],
    ['unknown row key', { rows: [{ ...row, unknown: true }] }],
    ['unknown sheet key', { format: 'sheet', sheets: [{ name: 'Sheet 1', unknown: true }] }],
    ['a sheet list on a text preview', { sheets: [{ name: 'Sheet 1' }] }],
    ['a sheet name on a text preview', { sheet: 'Sheet 1' }],
    ['a missing encoding on a text preview', { encoding: null }],
    ['a missing delimiter on a text preview', { delimiter: null }],
    ['a 129-character sheet name', { format: 'sheet', sheets: [{ name: 'Sheet 1' }], sheet: 'x'.repeat(129), encoding: null, delimiter: null }],
    ['an encoding on a sheet preview', { format: 'sheet', sheets: [{ name: 'Sheet 1' }], sheet: 'Sheet 1' }],
    ['a delimiter on a sheet preview', { format: 'sheet', sheets: [{ name: 'Sheet 1' }], sheet: 'Sheet 1', encoding: null }],
    ['a missing sheet name on a sheet preview', { format: 'sheet', sheets: [{ name: 'Sheet 1' }], encoding: null, delimiter: null }],
    ['a bare more flag', { more: true }],
    ['row zero as the next window', { nextFrom: 0 }],
    ['unknown truncation key', { truncated: { ...response.truncated, unknown: true } }],
    ['501 rows', { rows: Array.from({ length: 501 }, (_, i) => ({ ...row, row: i + 1 })) }],
    ['201 cells', { rows: [{ ...row, cells: Array.from({ length: 201 }, () => 'x') }] }],
    ['2001 characters in a cell', { rows: [{ ...row, cells: ['x'.repeat(2001)] }] }],
    ['bad hash', { sha256: 'AB'.repeat(32) }],
  ])('rejects %s', (_label, override) => {
    expect(attachmentPreviewSchema.safeParse({ ...response, ...override }).success).toBe(false);
  });
});

describe('text preview continuation', () => {
  const resume = 'synthetic-token';
  const requestWithResume = { ...request, resume };
  const responseWithResume = { ...response, resume };

  it('accepts an opaque token in the request and in text responses, including null in responses', () => {
    expect(attachmentPreviewRequestSchema.parse(requestWithResume)).toEqual(requestWithResume);
    expect(matchesJsonSchema(attachmentPreviewRequestArtifact, requestWithResume)).toBe(true);
    for (const answer of [responseWithResume, { ...responseWithResume, resume: null }]) {
      expect(attachmentPreviewSchema.parse(answer)).toEqual(answer);
      expect(matchesJsonSchema(attachmentPreviewArtifact, answer)).toBe(true);
    }
  });

  it('rejects a token longer than 512 characters', () => {
    const invalid = 'x'.repeat(513);
    expect(attachmentPreviewRequestSchema.safeParse({ ...request, resume: invalid }).success).toBe(false);
    expect(attachmentPreviewSchema.safeParse({ ...response, resume: invalid }).success).toBe(false);
    expect(attachmentPreviewRequestArtifact.properties.resume.maxLength).toBe(512);
    const textResume = attachmentPreviewArtifact.anyOf.find(branch => branch.properties.format.const === 'text')?.properties.resume;
    expect(textResume?.anyOf.find(arm => arm.type === 'string')?.maxLength).toBe(512);
  });

  it('keeps the sheet response free of a text continuation', () => {
    const sheet = { ...responseWithResume, format: 'sheet', sheet: 'Data', sheets: [{ name: 'Data' }], encoding: null, delimiter: null };
    expect(attachmentPreviewSchema.safeParse(sheet).success).toBe(false);
    expect(matchesJsonSchema(attachmentPreviewArtifact, sheet)).toBe(false);
  });
});
