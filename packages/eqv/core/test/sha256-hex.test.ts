import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/canonical.js';
import { layoutDocumentSchema, layoutRevision, type LayoutDocument } from '../src/index.js';

// `crypto.subtle` exists only in a secure context (HTTPS or localhost): plain HTTP at a LAN address has none (#3818).
const withoutSubtle = (): void => {
  vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
};
afterEach(() => vi.unstubAllGlobals());

const layout = (): LayoutDocument => layoutDocumentSchema.parse(
  JSON.parse(readFileSync(new URL('../../fixtures/cluster-single/layout.json', import.meta.url), 'utf8')));

describe('sha256Hex without crypto.subtle (#3818)', () => {
  it('resolves the SHA-256 of "abc" with the pure-JS fallback', async () => {
    withoutSubtle();
    await expect(sha256Hex('abc')).resolves.toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('gives layoutRevision the same value as with crypto.subtle', async () => {
    const native = await layoutRevision(layout());
    withoutSubtle();
    await expect(layoutRevision(layout())).resolves.toBe(native);
  });
});

describe('sha256Hex native and fallback', () => {
  const MIB = 1024 * 1024;
  const INPUTS = [
    ['empty', ''],
    ['ASCII', 'eqv canonical json {"b":1,"a":[1,2]}'],
    ['Hangul', '설비 온보딩 장비 레이아수정'],
    ['1 MiB', '가'.repeat(MIB / 3)],
  ] as const;

  it.each(INPUTS)('give the same hash for %s', async (_name, text) => {
    const native = await sha256Hex(text);
    withoutSubtle();
    await expect(sha256Hex(text)).resolves.toBe(native);
  });
});
