import { useCallback, useMemo, useState } from 'react';
import { useElementSize } from '../state/useElementSize';
import { fitParts, fitsLine, ONLY_WHOLE, othersIn, PART_GAP, type OtherNames } from './chartTextFit';
import { elementTextFont, useChartFontGeneration } from './chartTextMeasure';
import { useShownInputs } from './usePanelShown';

/** The page and the canvas place the same letters up to this many px apart. What is drawn may stand this far past the text it is drawn for. */
const LAYOUT_SLACK = 1;
const oneLine = (text: string) => text.replace(/\s+/gu, ' ');
type Drawn = { name: string; value: string; share: string };

/** Letters that are painted and are no text of the page: CSS writes them from the attribute, so no one can select, copy, find or read them. */
export const PaintedText = ({ text, className = '' }: { text: string; className?: string }) =>
  <span aria-hidden data-painted-text={text} className={`before:content-[attr(data-painted-text)] ${className}`} />;

/**
 * A text of the page beside a drawing, in the room it has: a name, a figure (`value`) or both. CSS alone cuts a number in the middle.
 *
 * - The whole text is the only one in the page. It gives the box its width, and selecting, copying, a screen reader and the tooltip read it. Its letters
 *   are not painted, its selection is.
 * - What is painted over it is decoration (`PaintedText`). `chartTextFit` shortens the name and says which figures stand.
 * - Each figure, and a name that has no short form (`ONLY_WHOLE`), is one piece on a line that wraps, and the box shows one line. So a piece without
 *   room is gone whole at once, also before the box is measured and while a new size or font is still on its way to the fitting.
 */
export function FittedText({ name = '', value = '', share = '', gap = '', others, nothing = '', titled = false, centred = false, className = 'max-w-full' }: {
  name?: string; value?: string; share?: string;
  /** Between the name and the value. */
  gap?: string;
  /** The names a short one must not fit; none where it is not given. Keep the identity while they are the same: a new one fits the text again. */
  others?: OtherNames;
  /** What stands there when neither the name nor the value has room. */
  nothing?: string;
  /** The whole text is the tooltip also where nothing is left out. */
  titled?: boolean;
  /** A shortened text stands in the middle of the room, not at its start. */
  centred?: boolean;
  /** The most room there is. */
  className?: string;
}) {
  const generation = useChartFontGeneration({ enabled: true });
  const [node, setNode] = useState<HTMLElement | null>(null);
  const { ref, width, height } = useElementSize(true, false, true);
  const attach = useCallback((next: HTMLElement | null) => { ref(next); setNode(next); }, [ref]);
  // A hidden box is 0px wide and says nothing about the room.
  const [box, setBox] = useState<{ width: number; height: number | null } | null>(null);
  if (width && (box?.width !== width || box.height !== height)) setBox({ width, height });
  const whole = useMemo(() => {
    const parts = { name: oneLine(name), value: oneLine(value), share: oneLine(share) };
    return { ...parts, gap: parts.name && gap, text: parts.name + (parts.value && (parts.name && gap) + parts.value) + (parts.share && PART_GAP + parts.share) };
  }, [name, value, share, gap]);
  const rivals = useMemo(() => others ?? othersIn([whole.name]), [others, whole.name]);
  const inputs = useShownInputs({ whole, rivals, box, node, generation });
  // An arrived font is read again, and so is a new text size, which changes the height of the line.
  const [fontNode, fontGeneration, lineHeight] = [inputs?.node, inputs?.generation, inputs?.box?.height];
  const font = useMemo(() => { void [fontGeneration, lineHeight]; return fontNode && elementTextFont(fontNode); }, [fontNode, fontGeneration, lineHeight]);
  const drawn = useMemo<Drawn | undefined>(() => {
    if (!inputs?.box || !font) return undefined;
    const { whole, rivals, box } = inputs;
    if (fitsLine(whole.text, box.width + LAYOUT_SLACK, font)) return whole;
    // The share is left out first, and `value` then holds the figure alone.
    return { ...fitParts(whole, box.width, rivals, font), share: '' };
  }, [inputs, font]);
  // Until the first fitting the whole text is offered; the line drops the figures it has no room for.
  const { name: head, value: figure, share: part } = drawn ?? whole;
  const cut = head !== whole.name || figure !== whole.value || part !== whole.share;
  return <span ref={attach} title={titled || cut ? whole.text : undefined} className={`relative block min-w-0 whitespace-nowrap ${className}`}>
    <span className="block overflow-hidden text-transparent forced-colors:opacity-0">{whole.text}</span>
    <span aria-hidden className={`pointer-events-none absolute inset-y-0 -right-px flex flex-wrap content-start overflow-clip ${centred ? '-left-px justify-center' : 'left-0'}`}>
      {/* One line high and 0px wide, it holds the first line, so that a figure alone leaves to a line below the box too. */}
      <span className="h-lh w-0" />
      {head && <PaintedText text={head} className={rivals === ONLY_WHOLE ? 'whitespace-pre' : 'max-w-full overflow-hidden'} />}
      {figure && <PaintedText text={(head && whole.gap) + figure} className="whitespace-pre" />}
      {part && <PaintedText text={PART_GAP + part} className="whitespace-pre" />}
      {!head && !figure && nothing && <PaintedText text={nothing} />}
    </span>
  </span>;
}
