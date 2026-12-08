import { sha256Hex as contractsSha256Hex } from '@ap/contracts';
import { canonicalJson, layoutRevision, type LayoutDocument } from '@eqv/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

const MIB = 1024 * 1024;

// `crypto.subtle` exists only in a secure context (HTTPS or localhost): plain HTTP at a LAN address has none (#3818).
const withoutSubtle = (): void => {
  vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
};
afterEach(() => vi.unstubAllGlobals());

const LAYOUTS: [string, LayoutDocument][] = [
  ['minimal', { kind: 'equipment-layout', equipmentId: 'PM01' } as unknown as LayoutDocument],
  ['Hangul', { kind: 'equipment-layout', equipmentId: 'PM01', name: '주설비 에징 스테이션' } as unknown as LayoutDocument],
  ['1 MiB', { kind: 'equipment-layout', equipmentId: 'PM01', name: '가'.repeat(MIB / 3) } as unknown as LayoutDocument],
];

// @eqv/core imports no @ap/* (ADR-0132) and keeps a pinned copy of SHA-256; without crypto.subtle its hash is that copy.
// `sha256Hex` is not exported, so the copy is reached through `layoutRevision` (= sha256Hex(canonicalJson(layout))).
describe('@eqv/core SHA-256 copy drift against @ap/contracts (#3818)', () => {
  it.each(LAYOUTS)('hashes the %s layout like @ap/contracts', async (_name, layout) => {
    const expected = `sha256:${contractsSha256Hex(new TextEncoder().encode(canonicalJson(layout)))}`;
    withoutSubtle();
    await expect(layoutRevision(layout)).resolves.toBe(expected);
  });
});
