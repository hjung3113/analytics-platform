import { describe, expect, it } from 'vitest';
// The canonical contracts source the `./data-file-policy` leaf compiles (#3807): the suite needs no built `dist`. The
// compiled subpath runs where the build goes first, in the `@ap/platform-api` suite.
import {
  DATA_FILE_EXTENSIONS,
  DATA_FILE_MIME_TYPES,
  DATA_FILE_SNIFF_BYTES,
  dataFileContentMismatch,
  dataFileExtension,
  // eslint-disable-next-line ap/no-relative-package-escape -- the leaf compiles this canonical source; the test must not need the built dist
} from '../../../contracts/src/adapter/data-file-policy.ts';
import * as contracts from '@ap/contracts';

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const bytes = (...values: number[]) => new Uint8Array(values);
/** `size` bytes of ASCII text with a NUL at `nulAt`. */
const textWithNul = (size: number, nulAt: number) => {
  const text = new Uint8Array(size).fill(0x61);
  text[nulAt] = 0x00;
  return text;
};

describe('data-file policy', () => {
  it('is the module the SDK entry exports', () => {
    expect(contracts.DATA_FILE_EXTENSIONS).toBe(DATA_FILE_EXTENSIONS);
    expect(contracts.DATA_FILE_MIME_TYPES).toBe(DATA_FILE_MIME_TYPES);
    expect(contracts.DATA_FILE_SNIFF_BYTES).toBe(DATA_FILE_SNIFF_BYTES);
    expect(contracts.dataFileExtension).toBe(dataFileExtension);
    expect(contracts.dataFileContentMismatch).toBe(dataFileContentMismatch);
  });

  it.each([
    ['a.csv', '.csv'],
    [' A.TSV ', '.tsv'],
    ['b.Log', '.log'],
    ['c.txt', '.txt'],
    ['d.xlsx', '.xlsx'],
    ['e.xls', undefined],
    ['f.csv.exe', undefined],
    ['g', undefined],
  ])('names the extension of %j as %s', (name, extension) => {
    expect(dataFileExtension(name)).toBe(extension);
  });

  it('records one MIME type per extension and reads 64 KiB', () => {
    expect(Object.keys(DATA_FILE_MIME_TYPES)).toEqual([...DATA_FILE_EXTENSIONS]);
    expect(DATA_FILE_SNIFF_BYTES).toBe(64 * 1024);
  });

  it.each([
    ['plain text', '.csv', false, new TextEncoder().encode('a,b\n1,2\n')],
    ['an empty text file', '.log', false, bytes()],
    ['a NUL byte in text', '.txt', true, bytes(0x61, 0x00, 0x62)],
    ['UTF-16 LE text', '.tsv', true, bytes(0xff, 0xfe, 0x61, 0x00)],
    ['a NUL as the last byte of the window', '.txt', true, textWithNul(DATA_FILE_SNIFF_BYTES + 1, DATA_FILE_SNIFF_BYTES - 1)],
    ['a NUL just past the window', '.txt', false, textWithNul(DATA_FILE_SNIFF_BYTES + 1, DATA_FILE_SNIFF_BYTES)],
    ['an .xlsx with the zip signature', '.xlsx', false, bytes(...ZIP, 0x00, 0x00)],
    ['an .xlsx that is not a zip', '.xlsx', true, new TextEncoder().encode('a,b')],
    ['an .xlsx shorter than the signature', '.xlsx', true, bytes(...ZIP.slice(0, 3))],
    ['an empty .xlsx', '.xlsx', true, bytes()],
  ] as const)('judges %s (%s) as a mismatch: %s', (_label, extension, mismatch, head) => {
    expect(dataFileContentMismatch(extension, head)).toBe(mismatch);
  });
});
