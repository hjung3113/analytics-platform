import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, Dialog, DialogContent, DialogTitle, IconButton, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { DetailDrawer } from '../DetailDrawer';

// #3738: `returnFocusRef` is read when the drawer closes, so an opener that was replaced while the drawer was open still gets the focus back.

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, primary: true, pageKeys: [],
    features: { export: false, savedView: false, annotate: false, compare: false, board: false } }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
beforeEach(() => {
  vi.useFakeTimers();
  for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage());
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

function SlotHost({ name }: { name: string }) {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label={name} />;
}
function Slot({ name, children }: { name: string; children?: ReactNode }) {
  return <DetailPanelSlotProvider>{children}<SlotHost name={name} /></DetailPanelSlotProvider>;
}
const tree = (ui: ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{ui}</PlatformProvider></I18nProvider>;
const tabs = (label: string) => [{ id: 'a', label, content: <p>{label}</p> }];

it.each(['Escape', 'Enter', 'pointer'])('returns to an IconButton without opening a tag after %s', async action => {
  const outsideEscape = vi.fn();
  function Fixture() {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    return <Slot name="Tools">
      <IconButton label="Open detail" ref={trigger} onClick={() => setOpen(true)}
        onKeyDown={event => { if (event.key === 'Escape') outsideEscape(); }}><House aria-hidden /></IconButton>
      {open && <DetailDrawer title="Detail" returnFocusRef={trigger} onClose={() => setOpen(false)}
        tabs={tabs('Body')} />}
    </Slot>;
  }
  render(tree(<Fixture />));
  const trigger = screen.getByRole('button', { name: 'Open detail' });
  fireEvent.click(trigger);
  const close = screen.getByRole('button', { name: /닫기|Close/ });
  expect(close).toHaveFocus();
  if (action === 'Escape') fireEvent.keyDown(close, { key: 'Escape' });
  else if (action === 'Enter') {
    // A native button's Enter default dispatches click. jsdom does not implement that default.
    fireEvent.keyDown(close, { key: 'Enter' });
    fireEvent.click(close, { detail: 0 });
  } else fireEvent.click(close, { detail: 1 });
  act(() => vi.runAllTimers());
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument();
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(outsideEscape).toHaveBeenCalledOnce();
});

/** The trigger is swapped for a new element (a card that re-renders its button) while the drawer is open; the ref follows the live one. */
function Replaceable({ fallback }: { fallback?: boolean }) {
  const [open, setOpen] = useState(false);
  const [generation, setGeneration] = useState(0);
  const trigger = useRef<HTMLButtonElement | null>(null);
  return <>
    <button type="button" onClick={() => setGeneration(count => count + 1)}>replace trigger</button>
    <button key={generation} type="button" ref={trigger} onClick={() => setOpen(true)}>{`trigger ${generation}`}</button>
    <Slot name="one">
      {open && <DetailDrawer title="Detail" returnFocusRef={fallback ? { current: null } : trigger} onClose={() => setOpen(false)} tabs={tabs('Body')} />}
    </Slot>
  </>;
}

it('closing hands focus to the element the ref points at now, not the opener that was replaced while the drawer was open', () => {
  render(tree(<Replaceable />));
  fireEvent.click(screen.getByRole('button', { name: 'trigger 0' }));
  expect(screen.getByRole('dialog', { name: 'Detail' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'replace trigger' }));
  const replacement = screen.getByRole('button', { name: 'trigger 1' });
  fireEvent.click(screen.getByRole('button', { name: /닫기|Close/ }));
  expect(screen.queryByRole('dialog', { name: 'Detail' })).toBeNull();
  vi.runAllTimers();
  expect(document.activeElement).toBe(replacement);
});

it('without a connected target the previous return focus behaviour stays', () => {
  render(tree(<Replaceable fallback />));
  const first = screen.getByRole('button', { name: 'trigger 0' });
  first.focus();
  fireEvent.click(first);
  fireEvent.click(screen.getByRole('button', { name: /닫기|Close/ }));
  vi.runAllTimers();
  expect(document.activeElement).toBe(first);
});

function ListLeaveHost({ isInList, onListLeave, withPortalDialog = false, withModal = false, outsideControl = false, otherList = false, focusOnOpen }: {
  isInList: boolean;
  onListLeave?: (close: () => void) => void;
  withPortalDialog?: boolean;
  withModal?: boolean;
  outsideControl?: boolean;
  otherList?: boolean;
  focusOnOpen?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const list = useRef<HTMLDivElement>(null);
  const other = useRef<HTMLDivElement>(null);
  return <>
    <input aria-label="outside search" />
    <button type="button" data-testid="other">other control</button>
    {outsideControl && <button type="button">short-lived</button>}
    <div ref={list} tabIndex={-1} data-testid="list-target" />
    <div ref={other} tabIndex={-1} />
    <Slot name="list-leave">
      {open && <DetailDrawer title="Detail" isInList={isInList} listFocusRef={otherList ? other : list} {...(focusOnOpen === undefined ? {} : { focusOnOpen })}
        onClose={() => setOpen(false)}
        onListLeave={() => (onListLeave ? onListLeave(() => setOpen(false)) : setOpen(false))}
        tabs={[{ id: 'a', label: 'Body', content: <>
          <button type="button">inside action</button>
          {withModal && <Dialog open><DialogContent><DialogTitle>modal</DialogTitle><button type="button">real modal action</button></DialogContent></Dialog>}
          {withPortalDialog && createPortal(
            <div role="dialog" aria-label="drawer modal"><button type="button">modal action</button></div>,
            document.body,
          )}
        </> }]} />}
    </Slot>
  </>;
}

describe('DetailDrawer list-leave focus (#4971)', () => {
  it('keeps focus on an outside input when the drawer closes by itself', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const outside = screen.getByLabelText('outside search');
    fireEvent.pointerDown(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(outside);
  });

  it('moves focus to the list when focus was inside the drawer', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const inside = screen.getByRole('button', { name: 'inside action' });
    inside.focus();
    expect(document.activeElement).toBe(inside);

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });

  it('moves focus to the list when nobody has focus', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    fireEvent.pointerDown(document.body);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });

  it('keeps focus on an outside input reached after the focus inside was dropped', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const inside = screen.getByRole('button', { name: 'inside action' });
    inside.focus();
    // The dropped focus names no destination, so the drawer sees no move out of it.
    inside.blur();
    const outside = screen.getByLabelText('outside search');
    outside.focus();

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(outside);
  });

  it('keeps focus on another control that claimed it in the same task', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const other = screen.getByTestId('other');
    view.rerender(tree(<ListLeaveHost isInList={false} onListLeave={close => { close(); other.focus(); }} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(other);
  });

  // #5064: the drawer decides from its own record and the free focus as it leaves, so nothing later can be mistaken for its focus.
  it('leaves a focus lost outside after the drawer has left to the outside area', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} outsideControl />));
    screen.getByRole('button', { name: 'inside action' }).focus();
    view.rerender(tree(<ListLeaveHost isInList={false} outsideControl />));
    await Promise.resolve(); // the closing commit ends before anything else runs; no timer has
    screen.getByRole('button', { name: 'short-lived' }).focus();
    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).not.toBe(screen.getByTestId('list-target'));
  });

  it('leaves a focus held outside as the drawer leaves, and lost right after, to the outside area', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} outsideControl />));
    screen.getByRole('button', { name: 'inside action' }).focus();
    screen.getByRole('button', { name: 'short-lived' }).focus();
    view.rerender(tree(<ListLeaveHost isInList={false} outsideControl />));
    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).not.toBe(screen.getByTestId('list-target'));
  });

  it('leaves a focus that landed outside in the closing commit itself, and was lost at once, to the outside area', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} outsideControl />));
    screen.getByRole('button', { name: 'inside action' }).focus();
    view.rerender(tree(<ListLeaveHost isInList={false} outsideControl />));
    // Both before any microtask: the drawer is out, its hand-over still waits.
    screen.getByRole('button', { name: 'short-lived' }).focus();
    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(document.body);
  });

  it('moves no focus while the drawer stays, also when its effects run again', async () => {
    const stay = () => {};
    const view = render(<StrictMode>{tree(<ListLeaveHost isInList={false} onListLeave={stay} focusOnOpen={false} />)}</StrictMode>);
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(document.body);
    view.rerender(<StrictMode>{tree(<ListLeaveHost isInList={false} onListLeave={stay} focusOnOpen={false} otherList />)}</StrictMode>);
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps focus on an outside input when the drawer was only pressed', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const outside = screen.getByLabelText('outside search');
    outside.focus();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'inside action' }));
    view.rerender(tree(<ListLeaveHost isInList={false} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(outside);
  });

  it.each([false, true])('moves focus to the list when a modal of the drawer leaves with it (focused while leaving: %s)', async whileLeaving => {
    const view = render(tree(<ListLeaveHost isInList={true} withModal />));
    const action = screen.getByRole('button', { name: 'real modal action' });
    expect(screen.getByTestId('list-target').closest('[aria-hidden="true"]')).not.toBeNull();
    if (whileLeaving) screen.getByRole('dialog', { name: 'modal' }).focus();
    else action.focus();
    view.rerender(tree(<ListLeaveHost isInList={false} withModal
      onListLeave={close => { if (whileLeaving) { action.focus(); expect(document.activeElement).toBe(action); } close(); }} />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });

  it('keeps the drawer the owner of the focus in its dialog when that dialog is only pressed', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} withPortalDialog />));
    screen.getByRole('button', { name: 'modal action' }).focus();
    fireEvent.pointerDown(screen.getByRole('dialog', { name: 'drawer modal' }));
    view.rerender(tree(<ListLeaveHost isInList={false} withPortalDialog />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });

  it('moves focus to the list when a dialog opened by the drawer had focus', async () => {
    const view = render(tree(<ListLeaveHost isInList={true} withPortalDialog />));
    const modalButton = screen.getByRole('button', { name: 'modal action' });
    modalButton.focus();
    expect(document.activeElement).toBe(modalButton);

    // The focus is outside the drawer's own element, so only the record of the drawer tells that it was inside.
    view.rerender(tree(<ListLeaveHost isInList={false} withPortalDialog />));
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });
});
