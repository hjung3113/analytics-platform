import type { CSSProperties } from 'react';
import { useElementSize } from '../state/useElementSize';
import { HIDDEN_NAME, PART_GAP } from './chartTextFit';
import { DONUT_HOLE } from './donutOption';
import { FittedText } from './FittedText';

/** About how high the lines are: a caption, and the title size of the value. */
const [CAPTION, VALUE] = [16, 20];
/** Free px between a line and the ring on each side. */
const RING_GAP = 4;

/** The words in the hole of a donut. Each line has the width of the hole where it ends, so none runs over the ring: a name is shortened, a figure is whole or absent. */
export function DonutCentre({ name, value, share, height }: { name: string; value: string; share?: string; /** Px the engine draws in. The box around it can have another height. */ height: number }) {
  const { ref, width } = useElementSize(true, false, true);
  const heights = share === undefined ? [CAPTION, VALUE] : [CAPTION, VALUE, CAPTION];
  // A hidden box is 0px wide: it says nothing about the ring.
  const radius = width ? Math.min(width, height) * DONUT_HOLE / 200 : undefined;
  let top = -heights.reduce((sum, line) => sum + line, 0) / 2;
  const rooms = heights.map(line => {
    const edge = Math.max(Math.abs(top), Math.abs(top + line));
    top += line;
    return radius === undefined ? undefined : `${Math.max(0, Math.floor(2 * Math.sqrt(Math.max(0, radius ** 2 - edge ** 2))) - 2 * RING_GAP)}px`;
  });
  return <div ref={ref} style={{ '--donut-height': `${height}px` } as CSSProperties} className="pointer-events-none absolute inset-x-0 top-0 flex h-(--donut-height) flex-col items-center justify-center text-xs text-text-secondary">
    <div data-testid="donut-centre" className="flex flex-col items-center" style={{ '--donut-room-0': rooms[0], '--donut-room-1': rooms[1], '--donut-room-2': rooms[2] } as CSSProperties}>
      <FittedText name={name} centred className="max-w-(--donut-room-0)" />
      <FittedText value={value} centred className="t-card-title max-w-(--donut-room-1)" />
      {share !== undefined && <FittedText value={share} centred className="max-w-(--donut-room-2)" />}
    </div>
  </div>;
}

/** One key of a donut: name, value and share, which give way in the order of every text of a mark. A dot stands for a key of which nothing short is clear. */
export function DonutLegendLabel({ name, names, value, share }: { name: string; /** All names of the legend: a short one must not fit another. */ names: readonly string[]; value: string; share: string }) {
  return <FittedText name={name} value={value} share={share} gap={PART_GAP} others={names} nothing={HIDDEN_NAME} titled />;
}
