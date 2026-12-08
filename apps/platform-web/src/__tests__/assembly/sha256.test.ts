import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '@ap/contracts';

// `sha256Hex` derives stored address-state IDs and preference keys, and the eqv copy is pinned to it by a drift test:
// its own answers must be right, not only equal to a copy.
const bytes = (text: string) => new TextEncoder().encode(text);

describe('sha256Hex known answers (FIPS 180-4 examples)', () => {
  it.each([
    ['empty', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['448-bit two-block message', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['one million a', 'a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ])('hashes the %s vector', (_name, text, digest) => {
    expect(sha256Hex(bytes(text))).toBe(digest);
  });
});

describe('sha256Hex around the padding boundaries', () => {
  // 55 bytes fit one block with the length field, 56 need a second; 64 and 119/120 repeat that at the next block.
  it.each([1, 55, 56, 57, 63, 64, 65, 119, 120, 128])('matches node:crypto for %i bytes', length => {
    const message = Uint8Array.from({ length }, (_, i) => (i * 131 + 7) & 0xff);
    expect(sha256Hex(message)).toBe(createHash('sha256').update(message).digest('hex'));
  });
});
