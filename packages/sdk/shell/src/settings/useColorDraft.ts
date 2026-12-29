import { useEffect, useRef, useState } from 'react';
import type { BuiltInTheme, JsonValue, Text, ThemeAccent } from '@ap/contracts';
import { useReadHostPlatform } from '@ap/kernel/host';
import { checkTheme, deriveAccent } from '@ap/ui/theme';
import { sameJson } from './sameJson';
import { PROBLEMS } from './text';

/** A person dragging in the picker sends a change for every step; this long without one means that they stopped. */
const STOPPED_MS = 300;
const hexOf = (text: string) => /^#?([\da-f]{6})$/i.exec(text.trim())?.[1]?.toLowerCase();

/** The accent of a colour and why it cannot be used; no accent when the text is not a colour yet. */
function judge(text: string, from: BuiltInTheme): { accent: ThemeAccent; reasons: readonly Text[] } | undefined {
  const hex = hexOf(text);
  if (!hex) return undefined;
  const accent = deriveAccent(`#${hex}`);
  const check = checkTheme({ version: 1, from, accent });
  return { accent, reasons: check.ok ? [] : check.problems.map(problem => PROBLEMS[problem]) };
}

export type ColorDraft = ReturnType<typeof useColorDraft>;

/**
 * What is in the colour field while it is not the colour in use. `onAccept` gets a colour that passed, once per stop of the picker.
 * `stored` reads the theme stored now: a drag that began on another theme, or in another session, is dropped.
 */
export function useColorDraft(base: string, from: BuiltInTheme, stored: () => JsonValue | undefined, onAccept: (accent: ThemeAccent) => void) {
  const read = useReadHostPlatform();
  const now = () => {
    try {
      const { adapter, revision, user } = read();
      return { session: [adapter, revision, user.id], theme: stored() };
    } catch { return null; } // the whole app is gone
  };
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const waiting = useRef<{ text: string; began: ReturnType<typeof now> } | null>(null);
  const accept = (text: string) => {
    const judged = judge(text, from);
    if (!judged || judged.reasons.length > 0) return;
    setDraft(null);
    if (judged.accent.base !== base.toLowerCase()) onAccept(judged.accent);
  };
  const settle = () => {
    clearTimeout(timer.current);
    const drag = waiting.current;
    waiting.current = null;
    if (!drag) return;
    const current = now();
    if (current && drag.began?.session.every((part, at) => part === current.session[at]) && sameJson(drag.began.theme, current.theme)) accept(drag.text);
    else setDraft(null);
  };
  const latest = useRef(settle);
  useEffect(() => { latest.current = settle; });
  // Closing the window right after a drag still saves the colour the person stopped at.
  useEffect(() => () => latest.current(), []);
  const text = draft ?? base;
  const judged = draft === null ? undefined : judge(draft, from);
  const hex = hexOf(text);
  return {
    text,
    /** For the picker, which shows only whole colours. */
    color: hex ? `#${hex}` : base,
    /** Undefined while the text is no colour, empty when nothing is wrong. */
    reasons: draft === null ? [] : judged?.reasons,
    type: (value: string) => { cancelWait(); setDraft(value); accept(value); },
    drag: (value: string) => {
      setDraft(value);
      waiting.current = { text: value, began: waiting.current ? waiting.current.began : now() };
      clearTimeout(timer.current);
      timer.current = setTimeout(() => latest.current(), STOPPED_MS);
    },
    settle,
    /** Another choice replaces what the person was picking. */
    drop: () => { cancelWait(); setDraft(null); },
  };
  function cancelWait() { clearTimeout(timer.current); waiting.current = null; }
}
