import { useEffect, useLayoutEffect, useRef, type KeyboardEventHandler } from 'react';
import { Input } from '../components/shadcn/input';

export type HexColor = `#${string}`;

/** Canonical opaque sRGB colour. Accept a six-digit hex with or without its leading #. */
export function parseHexColor(text: string): HexColor | undefined {
  const digits = /^#?([\da-f]{6})$/i.exec(text.trim())?.[1];
  return digits ? `#${digits.toLowerCase()}` : undefined;
}

type ColorFieldProps = {
  color: string;
  text: string;
  pickerLabel: string;
  hexLabel: string;
  invalid?: boolean;
  describedBy?: string;
  autoFocusHex?: boolean;
  onText: (text: string) => void;
  onNativeInput: (color: HexColor) => void;
  onNativeCommit?: (color: HexColor) => void;
  onNativeBlur?: () => void;
  onHexBlur?: () => void;
  onHexKeyDown?: KeyboardEventHandler<HTMLInputElement>;
};

/** Native colour control and its matching hex field. Callers own validation and acceptance. */
export function ColorField({
  color, text, pickerLabel, hexLabel, invalid, describedBy, autoFocusHex,
  onText, onNativeInput, onNativeCommit, onNativeBlur, onHexBlur, onHexKeyDown,
}: ColorFieldProps) {
  const native = useRef<HTMLInputElement>(null);
  const hex = useRef<HTMLInputElement>(null);
  const commit = useRef(onNativeCommit);
  useLayoutEffect(() => { commit.current = onNativeCommit; }, [onNativeCommit]);
  const commitsNatively = onNativeCommit !== undefined;
  useLayoutEffect(() => {
    const input = native.current;
    if (!input || !commitsNatively) return;
    // React's change event coalesces input and change for colour controls. The browser's change is the committed one.
    const settle = () => {
      const parsed = parseHexColor(input.value);
      if (parsed) commit.current?.(parsed);
    };
    input.addEventListener('change', settle);
    return () => input.removeEventListener('change', settle);
  }, [commitsNatively]);
  useEffect(() => { if (autoFocusHex) hex.current?.focus(); }, [autoFocusHex]);
  const change = (value: string) => {
    const parsed = parseHexColor(value);
    if (parsed) onNativeInput(parsed);
  };
  return <div className="flex items-center gap-2" data-color-field="">
    <input ref={native} type="color" aria-label={pickerLabel} value={color}
      onChange={commitsNatively ? () => {} : event => change(event.currentTarget.value)}
      onInput={commitsNatively ? event => change(event.currentTarget.value) : undefined} onBlur={onNativeBlur}
      className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-border-control bg-surface-card p-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring" />
    <span className="w-32"><Input ref={hex} inputSize="toolbar" inputFont="mono" aria-label={hexLabel}
      aria-invalid={invalid || undefined} aria-describedby={describedBy} maxLength={7} spellCheck={false}
      value={text} onChange={event => onText(event.target.value)} onBlur={onHexBlur} onKeyDown={onHexKeyDown} /></span>
  </div>;
}
