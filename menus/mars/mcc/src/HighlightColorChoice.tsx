import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, ColorPalette, type HexColor } from '@ap/ui';
import { highlightColorForHex, highlightColorGrid, highlightColorHex, highlightPalette, type HighlightColor } from './highlightColors';
import { MCC_MESSAGES } from './messages';
import type { useHighlightColors } from './useHighlightColors';

export function HighlightColorChoice({ label, color, usedByOther, colors, onPick, onPreview, children }: {
  label: string;
  color: HighlightColor;
  usedByOther: ReadonlySet<HighlightColor>;
  colors: ReturnType<typeof useHighlightColors>;
  onPick: (color: HighlightColor) => void;
  onPreview: (color: HighlightColor | null) => void;
  children: ReactNode;
}) {
  const m = useMessages(MCC_MESSAGES);
  const { tx } = useI18n();
  const preview = useRef(onPreview);
  const row = useRef<HTMLElement | null>(null);
  const name = typeof color === 'string' ? color : tx(highlightPalette[color - 1]?.name ?? MCC_MESSAGES.highlightColorGroup);
  const entry = (id: HighlightColor, text: string) => {
    const used = usedByOther.has(id);
    return { id: String(id), name: used ? m('highlightColorUsed', { name: text }) : text, color: highlightColorHex(id), used };
  };
  useLayoutEffect(() => { preview.current = onPreview; }, [onPreview]);
  useEffect(() => () => preview.current(null), []);
  return <ColorPalette
    anchorRef={row}
    trigger={<Button ref={button => { row.current = button?.closest('li') ?? null; }}
      type="button" size="icon-xs" variant="ghost" className="size-6" aria-description={name}
      aria-label={m('highlightChangeColorLine', { label })} title={m('highlightChangeColor')}>{children}</Button>}
    palette={highlightColorGrid.map(({ id, name }) => entry(id, tx(name)))}
    ownColors={colors.ownColors.map(hex => entry(hex, hex))} value={String(color)} seed={highlightColorHex(color)}
    labels={{
      popover: m('highlightColorGroupLine', { label }), grid: m('highlightColorGroup'), add: m('highlightColorAdd'),
      pick: m('highlightColorPick'), hex: m('highlightColorHex'), apply: m('highlightColorApply'),
      remove: color => m('highlightColorRemove', { color }),
    }}
    onPick={id => onPick(id.startsWith('#') ? id as HexColor : Number(id))}
    onOwnPick={hex => {
      const picked = highlightColorForHex(hex);
      if (typeof picked === 'string') colors.addOwn(picked);
      onPick(picked);
    }}
    onOwnRemove={colors.removeOwn}
    onPreview={hex => onPreview(hex === null ? null : highlightColorForHex(hex))}
  />;
}
