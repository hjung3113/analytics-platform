import { useEffect, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type RefObject } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import { SegmentedRadio } from '@ap/components';
import {
  bindingLabel, CHART_ACTIONS, CHART_KEY_SETS, conflictsOf, formatBinding, normalizeKeyCode, refusal, takeChartKey, wantedBinding, type ChartAction, type ChartActionId,
} from '@ap/components/host';
import { useI18n } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, isFocusUnclaimed, KeyboardShortcut, StatusBadge } from '@ap/ui';
import { ChartKeysUnread } from './ChartKeysItem';
import { questionText, setLabel, withActions } from './chartKeyWords';
import { Reasons, reveal } from './Setting';
import { T } from './text';
import type { ChartKeysState, ChartKeyStep } from './useChartKeys';

const GROUPS = ['wheel', 'drag', 'key'] as const;
const COMBINATIONS = ['', 'Mod+', 'Shift+', 'Alt+', 'Mod+Shift+', 'KeyX+', 'KeyY+', 'KeyZ+'];
const MODIFIER = /^(?:Control|Shift|Alt|Meta)(?:Left|Right)$/;
const HINT = 'chart-key-press-hint';

type Leave = (step: ChartKeyStep) => void;
type RowProps = { state: ChartKeysState; action: ChartAction; onLeave: Leave };

/** Focus that goes elsewhere on the page. When the browser window loses it, the element stays the active one of its document. */
const leaves = ({ currentTarget, relatedTarget }: FocusEvent) => !currentTarget.contains(relatedTarget) && !currentTarget.contains(document.activeElement);

/** When an answer of the account removes or disables the control that has the focus, the focus goes to the row of that control, or to the set. */
function useKeptFocus({ changeButtons, focusHome }: ChartKeysState) {
  const last = useRef<HTMLElement | null>(null), home = useRef<ChartActionId | null>(null);
  // Before the dialog's focus trap sees a control go away. Focus that was moved elsewhere is not on `body` and stays there.
  useLayoutEffect(() => {
    const node = last.current, active = document.activeElement;
    if (!node || (node.isConnected && !node.matches(':disabled')) || (active !== node && !isFocusUnclaimed())) return;
    last.current = null;
    focusHome(home.current);
  });
  return {
    onFocus: ({ currentTarget, target }: FocusEvent<HTMLElement>) => {
      // The options of an open menu are not in the list, and the menu gives the focus back itself.
      if (!currentTarget.contains(target)) return;
      last.current = target;
      home.current = [...changeButtons.current].find(([, button]) => button.closest('li')?.contains(target))?.[0] ?? null;
    },
    // The control that loses the focus with the whole browser window is still the active one of the document.
    onBlur: ({ target }: FocusEvent<HTMLElement>) => { if (document.activeElement !== target) last.current = null; },
  };
}

/** The set, every action with its keys, and the keys that never change. */
export default function ChartKeyList({ state, back }: { state: ChartKeysState; back: RefObject<HTMLButtonElement | null> }) {
  const { lang, tx } = useI18n();
  const { unread } = state;
  const keptFocus = useKeptFocus(state);
  const down = useRef(new Set<number>());
  const left = useRef<(() => void) | null>(null);
  const settle = () => { if (down.current.size > 0) return; left.current?.(); left.current = null; };
  // Never at once. While the focus is on its way, the dialog's focus trap takes it when anything is removed. And under a pressed pointer the
  // rows would move, so that its click lands on another button: a question then closes once no pointer is down.
  const onLeave: Leave = step => { left.current = () => state.end(step); setTimeout(settle); };
  useEffect(() => {
    const pressed = down.current, listening = new AbortController(), { signal } = listening;
    // The click comes after the release.
    const released = ({ pointerId }: PointerEvent) => { pressed.delete(pointerId); setTimeout(settle); };
    window.addEventListener('pointerup', released, { signal });
    window.addEventListener('pointercancel', released, { signal });
    // A release in another window is not heard.
    window.addEventListener('blur', () => { pressed.clear(); settle(); }, { signal });
    return () => { listening.abort(); pressed.clear(); left.current = null; };
  }, []);
  return <div className="grid gap-4" {...keptFocus} onPointerDownCapture={({ pointerId }) => { down.current.add(pointerId); }}
    // A key still held from one button must not press the next one, which has the focus by then.
    onKeyDownCapture={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}>
    {unread && <ChartKeysUnread unread={unread} onAgain={() => { back.current?.focus(); state.readAgain(); }} />}
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
      <div ref={state.setBox}><SegmentedRadio label={tx(T.keySet)} value={state.keys.set} onChange={state.chooseSet} disabled={unread !== null}
        options={CHART_KEY_SETS.map(set => ({ value: set, label: setLabel(set, lang) }))} /></div>
      {state.canResetAll && <Button type="button" variant="ghost" size="toolbar" onClick={state.resetAll}><RotateCcw className="size-3.5" aria-hidden />{tx(T.resetAll)}</Button>}
    </div>
    {GROUPS.map(group => <section key={group} aria-label={tx(T[group])}>
      <h4 className="t-table-header border-b border-border-subtle pb-1 text-text-secondary">{tx(T[group])}</h4>
      <ul>{CHART_ACTIONS.filter(({ takes }) => takes === group).map(action => <Row key={action.id} state={state} action={action} onLeave={onLeave} />)}</ul>
    </section>)}
    <p className="text-xs text-text-secondary break-keep">{tx(T.fixedKeys)}</p>
  </div>;
}

function Row({ state, action, onLeave }: RowProps) {
  const { lang, tx } = useI18n();
  const { id, takes } = action, label = action.label[lang];
  const { keys, keymap } = state, disabled = state.unread !== null;
  const step = state.step?.id === id ? state.step : null;
  const question = useRef<HTMLDivElement>(null);
  const binding = keymap.bindings.get(id) ?? null, lost = keymap.lost.has(id), changed = state.changed.includes(id);
  return <li className="grid gap-2 border-b border-border-subtle py-1 last:border-b-0">
    <div className="flex min-h-8 items-center">
      <span className="min-w-0 flex-1 pr-1.5 text-sm break-keep">{label}</span>
      {step?.at !== 'press' && (binding !== null ? <span className="whitespace-nowrap"><KeyboardShortcut>{bindingLabel(binding, lang)}</KeyboardShortcut></span>
        : !lost && <span className="text-xs text-text-muted">{tx(T.isOff)}</span>)}
      {takes === 'key' ? <PressButton state={state} action={action} onLeave={onLeave} /> : <CombinationMenu state={state} action={action} takes={takes} question={question} />}
      <Button type="button" variant="ghost" size="toolbar" disabled={disabled || binding === null} aria-label={tx(T.turnOffOf).replace('{action}', label)} onClick={() => state.turnOff(id)}>{tx(T.turnOff)}</Button>
    </div>
    {(changed || lost) && <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
      {lost && <><StatusBadge tone="warning">{tx(T.overlapped)}</StatusBadge><span>{withActions(tx(T.overlapsWith), conflictsOf(keys, id, wantedBinding(keys, id)), lang)}</span></>}
      {changed && <><StatusBadge tone="info">{tx(T.changed)}</StatusBadge>
        <Button type="button" variant="ghost" size="toolbar" className="ml-auto" disabled={disabled} aria-label={tx(T.resetOf).replace('{item}', label)} onClick={() => state.reset(id)}>{tx(T.reset)}</Button></>}
    </div>}
    {step?.at === 'press' && <div ref={reveal} className="grid justify-items-end gap-1"><Refused refused={step.refused} /><p id={HINT} className="text-xs text-text-secondary">{tx(T.pressEscape)}</p></div>}
    {step?.at === 'question' && <Question key={step.turn} box={question} state={state} action={action} step={step} onLeave={onLeave} />}
  </li>;
}

/** Stays the same button while it waits, so the focus is on it before, during and after. */
function PressButton({ state, action: { id, label }, onLeave }: RowProps) {
  const { lang, tx } = useI18n();
  const { step, changeButtons } = state;
  const waiting = step?.at === 'press' && step.id === id;
  const taken = useRef<string | null>(null);
  // Escape never comes here: the window takes it first. Tab leaves, so nobody is held in the button.
  const onKeyDown = (event: KeyboardEvent) => {
    const { code, nativeEvent, ctrlKey, metaKey, shiftKey, altKey } = event;
    if (!waiting || event.key === 'Tab') return;
    event.preventDefault();
    if (event.repeat || nativeEvent.isComposing || nativeEvent.keyCode === 229 || MODIFIER.test(code)) return;
    const key = normalizeKeyCode(code, shiftKey);
    if (state.offer(id, key ? formatBinding({ takes: 'key', mod: ctrlKey || metaKey, shift: key.shift, alt: altKey, held: null, code: key.code }) : code)) taken.current = code;
  };
  return <Button ref={node => { if (node) changeButtons.current.set(id, node); else changeButtons.current.delete(id); }} type="button" size="toolbar"
    variant={waiting ? 'secondary' : 'ghost'} disabled={state.unread !== null} aria-label={tx(waiting ? T.pressKeyOf : T.changeOf).replace('{action}', label[lang])}
    aria-describedby={waiting ? HINT : undefined} onClick={() => { if (!waiting) state.waitForPress(id); }} onKeyDown={onKeyDown}
    // Letting go of Space presses a button in some browsers, also when its keydown was used up.
    onKeyUp={event => { if (event.code === taken.current) event.preventDefault(); taken.current = null; }}
    onBlur={event => { if (waiting && leaves(event)) onLeave(step); }}>{tx(waiting ? T.pressKey : T.change)}</Button>;
}

function CombinationMenu({ state, action: { id, label }, takes, question }: Omit<RowProps, 'onLeave'> & { takes: 'wheel' | 'drag'; question: RefObject<HTMLDivElement | null> }) {
  const { lang, tx } = useI18n();
  const { keys, keymap, changeButtons } = state;
  const listed = COMBINATIONS.map(held => `${held}${takes === 'wheel' ? 'Wheel' : 'Drag'}`), wanted = wantedBinding(keys, id);
  const options = wanted === null || listed.includes(wanted) ? listed : [wanted, ...listed];
  return <DropdownMenu onOpenChange={open => { if (open) state.end(); }}>
    <DropdownMenuTrigger asChild><Button ref={node => { if (node) changeButtons.current.set(id, node); else changeButtons.current.delete(id); }} type="button" variant="ghost" size="toolbar"
      disabled={state.unread !== null} aria-label={tx(T.changeOf).replace('{action}', label[lang])}>{tx(T.change)}<ChevronDown className="size-3.5" aria-hidden /></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" onCloseAutoFocus={event => {
      // The menu holds the focus until it is gone, and gives it back to its button. A question comes first.
      if (!question.current) return;
      event.preventDefault();
      question.current.focus();
    }}>
      <DropdownMenuRadioGroup value={keymap.bindings.get(id) ?? ''} onValueChange={binding => { state.offer(id, binding, true); }}>
        {options.map(binding => {
          const reason = refusal(binding, takes), { off } = takeChartKey(keys, id, binding);
          const note = reason ? tx(reason) : off.length > 0 ? withActions(tx(T.overlapNote), off, lang) : null;
          return <DropdownMenuRadioItem key={binding} value={binding} disabled={reason !== null}>
            <span className="flex flex-1 items-center justify-between gap-6 whitespace-nowrap">{bindingLabel(binding, lang)}{note && <span className="text-xs text-text-muted">{note}</span>}</span>
          </DropdownMenuRadioItem>;
        })}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function Refused({ refused }: { refused: Extract<ChartKeyStep, { at: 'press' }>['refused'] }) {
  const { lang } = useI18n();
  if (!refused) return null;
  const { binding, reason } = refused, key = binding && `${bindingLabel(binding, lang)}: `;
  return <Reasons reasons={[{ ko: `${key}${reason.ko}`, en: `${key}${reason.en}` }]} />;
}

function Question({ box, state, action: { id, takes, label }, step, onLeave }: RowProps & { box: RefObject<HTMLDivElement | null>; step: Extract<ChartKeyStep, { at: 'question' }> }) {
  const { lang, tx } = useI18n();
  const { byMenu } = step, { binding, off } = takeChartKey(state.keys, id, step.binding);
  const text = questionText(binding, off, takes, lang), name = label[lang];
  // On the box and not on a button: the key that brought the question can still be down.
  useLayoutEffect(() => { reveal(box.current); if (!byMenu) box.current?.focus(); }, [box, byMenu]);
  return <div ref={box} role="group" tabIndex={-1} aria-label={text} onBlur={event => { if (leaves(event)) onLeave(step); }}
    className="grid gap-2 rounded-md border border-border-subtle bg-surface-sunken p-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring">
    <p className="text-xs break-keep">{text}</p>
    <div className="flex gap-2">
      <Button type="button" size="sm" aria-label={tx(T.confirmOf).replace('{action}', name)} onClick={state.accept}>{tx(T.change)}</Button>
      <Button type="button" variant="secondary" size="sm" aria-label={tx(T.cancelOf).replace('{action}', name)} onClick={state.cancel}>{tx(T.cancel)}</Button>
    </div>
  </div>;
}
