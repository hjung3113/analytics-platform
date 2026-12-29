import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { chartActionById } from '../input/chartActions';
import { actionOf, type ChartKeymap } from '../input/chartKeymap';
import type { createHeldKeys } from '../input/heldKeys';

export function TimelineWheelHint({ root, keys, keymap, lang }: {
  root: RefObject<HTMLElement | null>;
  keys: ReturnType<typeof createHeldKeys>;
  keymap: ChartKeymap;
  lang: 'ko' | 'en';
}) {
  const held = useSyncExternalStore(keys.subscribe, keys.get, keys.get);
  const action = actionOf(keymap, { kind: 'wheel', ...held }, held.held);
  const [active, setActive] = useState(false);
  const [ready, setReady] = useState<typeof held | null>(null);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let over = element.matches(':hover');
    const check = () => { setActive(over || element.contains(document.activeElement)); };
    const enter = () => { over = true; check(); };
    const leave = () => { over = false; check(); };
    const focusOut = (event: FocusEvent) => { setActive(over || (event.relatedTarget instanceof Node && element.contains(event.relatedTarget))); };
    const blur = () => { over = false; setActive(false); };
    element.addEventListener('pointerenter', enter);
    element.addEventListener('pointerleave', leave);
    element.addEventListener('focusin', check);
    element.addEventListener('focusout', focusOut);
    const regain = () => { over = element.matches(':hover'); check(); };
    window.addEventListener('focus', regain);
    window.addEventListener('blur', blur);
    check();
    return () => {
      element.removeEventListener('pointerenter', enter);
      element.removeEventListener('pointerleave', leave);
      element.removeEventListener('focusin', check);
      element.removeEventListener('focusout', focusOut);
      window.removeEventListener('focus', regain);
      window.removeEventListener('blur', blur);
    };
  }, [root]);

  useEffect(() => {
    if (!action) return;
    const timer = setTimeout(() => { setReady(held); }, 200);
    return () => { clearTimeout(timer); };
  }, [action, held]);

  return active && action && ready === held ? <span aria-hidden="true" className="pointer-events-none absolute right-2 top-2 rounded border border-border-subtle bg-surface-card px-2 py-1 text-text-secondary">{chartActionById(action).label[lang]}</span> : null;
}
