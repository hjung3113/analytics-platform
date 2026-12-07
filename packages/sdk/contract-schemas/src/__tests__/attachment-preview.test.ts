import { describe, expect, it } from 'vitest';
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
  more: true,
  truncated: { columns: false, cells: false },
};

describe('attachmentPreviewRequestSchema', () => {
  it('accepts a preview window and the available overrides', () => {
    expect(attachmentPreviewRequestSchema.parse(request)).toEqual(request);
    const withOverrides = { ...request, sheet: 'Sheet 1', encoding: 'cp949', delimiter: 'comma' };
    expect(attachmentPreviewRequestSchema.parse(withOverrides)).toEqual(withOverrides);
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
    const sheetPreview = { ...response, format: 'sheet', sheets: [{ name: 'Sheet 1' }] };
    const invalid = { ...sheetPreview, format: 'text' };
    expect(attachmentPreviewSchema.safeParse(invalid).success).toBe(false);
    expect(matchesJsonSchema(attachmentPreviewArtifact, invalid)).toBe(false);
    expect(matchesJsonSchema(attachmentPreviewArtifact, response)).toBe(true);
    expect(matchesJsonSchema(attachmentPreviewArtifact, sheetPreview)).toBe(true);
  });

  it('preserves source row numbers for text and sheet previews', () => {
    expect(attachmentPreviewSchema.parse(response)).toEqual(response);
    const sheet = { ...response, format: 'sheet', encoding: null, delimiter: null, sheets: [{ name: 'Sheet 1' }], sheet: 'Sheet 1' };
    expect(attachmentPreviewSchema.parse(sheet)).toEqual(sheet);
  });

  it.each([
    ['unknown key', { unknown: true }],
    ['unknown row key', { rows: [{ ...row, unknown: true }] }],
    ['unknown sheet key', { format: 'sheet', sheets: [{ name: 'Sheet 1', unknown: true }] }],
    ['a sheet list on a text preview', { sheets: [{ name: 'Sheet 1' }] }],
    ['unknown truncation key', { truncated: { ...response.truncated, unknown: true } }],
    ['501 rows', { rows: Array.from({ length: 501 }, (_, i) => ({ ...row, row: i + 1 })) }],
    ['201 cells', { rows: [{ ...row, cells: Array.from({ length: 201 }, () => 'x') }] }],
    ['2001 characters in a cell', { rows: [{ ...row, cells: ['x'.repeat(2001)] }] }],
    ['bad hash', { sha256: 'AB'.repeat(32) }],
  ])('rejects %s', (_label, override) => {
    expect(attachmentPreviewSchema.safeParse({ ...response, ...override }).success).toBe(false);
  });
});
