export function mccSeed(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  }
  return hash;
}

/** The bar and wafer-link source generation for one chunk. */
export function baseChunkVersion(equipmentId: string, from: string, to: string): string {
  const digest = mccSeed(`${equipmentId}|${from}|${to}`).toString(16).padStart(8, '0');
  return `v2-${digest}`;
}
