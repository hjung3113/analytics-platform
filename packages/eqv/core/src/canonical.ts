import { sha256Hex as pureSha256Hex } from './sha256.js';
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
// Build JSON directly: object enumeration would reorder integer-like keys after sorting.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => compare(a, b))
      .map(([key, v]) => `${JSON.stringify(key)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  // `crypto.subtle` exists only in a secure context (HTTPS or localhost); plain HTTP at a LAN address has none (#3818).
  const subtle = globalThis.crypto?.subtle;
  const hex = subtle
    ? Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    : pureSha256Hex(bytes);
  return `sha256:${hex}`;
}
