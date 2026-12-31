import type { TimelineChunk, TimelinePaint } from '@ap/components';
import type { MccWaferVisitRow } from './endpoints';
import { MCC_LINK_STATE, type MccWaferLinks, type MccWaferVisits } from './waferLinks';

export type HighlightTarget = { field: 'wafer' | 'Lot' | 'Module' | 'Motion'; value: string; name: string };
export const highlightUsesWaferData = (field: HighlightTarget['field']) => field === 'wafer' || field === 'Lot';
export const waferTargetId = ({ waferName, lotId, visitId }: MccWaferVisitRow) =>
  lotId === null ? visitId : JSON.stringify([waferName, lotId]);

export function linkedVisits(links: MccWaferLinks, index: number, answer: MccWaferVisits | null) {
  if (!answer || links.state[index] !== MCC_LINK_STATE.wafer) return [];
  return Array.from(links.visitOf.subarray(links.visitOffset[index], links.visitOffset[index + 1]),
    visit => answer.visits[visit]).filter(visit => visit !== undefined);
}

export function highlightChunks(chunks: readonly TimelineChunk[], base: TimelinePaint, label: string,
  match: (chunk: TimelineChunk, index: number) => boolean) {
  const colorOf = new Map(base.colorOf);
  const bars = new Map<string, number>();
  for (const chunk of chunks) {
    const original = base.colorOf.get(chunk.key);
    if (!original) continue;
    let colors: Uint8Array | undefined;
    for (let i = 0; i < chunk.start.length; i++) {
      if (!match(chunk, i)) continue;
      colors ??= original.slice();
      colors[i] = base.palette.length;
      bars.set(chunk.barId(i), chunk.start[i] ?? chunk.from);
    }
    if (colors) colorOf.set(chunk.key, colors);
  }
  const ids = Array.from(bars, ([id, start]) => ({ id, start }))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)).map(({ id }) => id);
  return {
    ids,
    paint: { colorOf, palette: [...base.palette, { label, colorToken: 'chart-remainder', colorVariable: '--mcc-highlight-1', emphasis: true }] } satisfies TimelinePaint,
  };
}
