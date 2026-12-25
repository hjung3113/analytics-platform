import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { cn } from '@ap/ui';
import { useElementSize } from '../state/useElementSize';
import { fitParts, fitsLine, joinParts, wholeParts, type OtherNames } from './chartTextFit';
import { elementTextFont, useChartFontGeneration } from './chartTextMeasure';
import { usePanelShown } from './usePanelShown';

/** The page and the canvas place the same letters up to this many px apart, so a text that fits its box is never taken for one that does not. */
const LAYOUT_SLACK = 1;
const NO_OTHERS: OtherNames = [];

/**
 * A text of the page beside a drawing, in the room it has: a name, a figure (`value`) or both, asked of `chartTextFit` as the engine's texts are,
 * because CSS cuts a number in the middle. The whole text gives the box its width and stays for a screen reader and for copying; only a copy over
 * it is shortened, so what is drawn never changes the room it was fitted to. Until a shown panel has measured the box, the whole text stands there.
 */
export function FittedText({ name = '', value = '', share, gap, others = NO_OTHERS, nothing = '', title, className, style }: {
  name?: string; value?: string; share?: string;
  /** Between the name and the value. */
  gap?: string;
  /** The names a short one must not fit. Keep the identity while they are the same: a new one fits the text again. */
  others?: OtherNames;
  /** What stands there when neither the name nor the value has room. */
  nothing?: string;
  /** Without it the whole text is the tooltip where a shorter one is drawn. */
  title?: string;
  className?: string; style?: CSSProperties;
}) {
  const generation = useChartFontGeneration({ enabled: true });
  const shown = usePanelShown();
  const [node, setNode] = useState<HTMLElement | null>(null);
  const { ref, width, height } = useElementSize(shown, false, true);
  const attach = useCallback((next: HTMLElement | null) => { ref(next); setNode(next); }, [ref]);
  // A hidden box is 0px wide: its text keeps the form it had, and is fitted again only where it comes back in another size.
  const [box, setBox] = useState<{ width: number; height: number | null } | null>(null);
  if (width && (box?.width !== width || box.height !== height)) setBox({ width, height });
  const text = joinParts(wholeParts({ name, value, share }), gap);
  const lineHeight = box?.height;
  const font = useMemo(() => {
    // An arrived font is read again, and so is a new text size, which changes the height of the line.
    void [generation, lineHeight];
    return node && elementTextFont(node);
  }, [node, generation, lineHeight]);
  const drawn = useMemo(() => {
    if (!box || !font) return text;
    const room = box.width + LAYOUT_SLACK;
    if (fitsLine(text, room, font)) return text;
    return joinParts(name ? fitParts({ name, value, share, gap }, room, others, font) : { name, value: '' }, gap) || nothing;
  }, [name, value, share, gap, others, nothing, text, box, font]);
  const cut = drawn !== text;
  return <span ref={attach} title={title ?? (cut ? text : undefined)} className={cn('relative block min-w-0 max-w-full overflow-hidden whitespace-nowrap', className)} style={style}>
    {cut ? <><span className="opacity-0">{text}</span><span aria-hidden className="absolute inset-0">{drawn}</span></> : text}
  </span>;
}
