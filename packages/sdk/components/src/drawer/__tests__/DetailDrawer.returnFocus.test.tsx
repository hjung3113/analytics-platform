import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, IconButton, useDetailPanelSlotHost } from '@ap/ui';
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

function ListLeaveHost({ isInList, onListLeave, withPortalDialog = false }: {
  isInList: boolean;
  onListLeave?: (close: () => void) => void;
  withPortalDialog?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const list = useRef<HTMLDivElement>(null);
  return <>
    <input aria-label="outside search" />
    <button type="button" data-testid="other">other control</button>
    <div ref={list} tabIndex={-1} data-testid="list-target" />
    <Slot name="list-leave">
      {open && <DetailDrawer title="Detail" isInList={isInList} listFocusRef={list}
        onClose={() => setOpen(false)}
        onListLeave={() => (onListLeave ? onListLeave(() => setOpen(false)) : setOpen(false))}
        tabs={[{ id: 'a', label: 'Body', content: <>
          <button type="button">inside action</button>
          {withPortalDialog && createPortal(
            <div role="dialog" aria-label="drawer modal"><button type="button">modal action</button></div>,
            document.body,
          )}
        </> }]} />}
    </Slot>
  </>;
}

describe('DetailDrawer list-leave focus (#4971)', () => {
  it('keeps focus on an outside input when the drawer closes by itself', () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const outside = screen.getByLabelText('outside search');
    fireEvent.pointerDown(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    vi.runAllTimers();
    expect(document.activeElement).toBe(outside);
  });

  it('moves focus to the list when focus was inside the drawer', () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const inside = screen.getByRole('button', { name: 'inside action' });
    inside.focus();
    expect(document.activeElement).toBe(inside);

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    vi.runAllTimers();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });

  it('moves focus to the list when nobody has focus', () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    fireEvent.pointerDown(document.body);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    vi.runAllTimers();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });

  it('keeps focus on an outside input reached after the focus inside was dropped', () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const inside = screen.getByRole('button', { name: 'inside action' });
    inside.focus();
    // The dropped focus names no destination, so the drawer sees no move out of it.
    inside.blur();
    const outside = screen.getByLabelText('outside search');
    outside.focus();

    view.rerender(tree(<ListLeaveHost isInList={false} />));
    vi.runAllTimers();
    expect(document.activeElement).toBe(outside);
  });

  it('keeps focus on another control that claimed it in the same task', () => {
    const view = render(tree(<ListLeaveHost isInList={true} />));
    const other = screen.getByTestId('other');
    view.rerender(tree(<ListLeaveHost isInList={false} onListLeave={close => { close(); other.focus(); }} />));
    vi.runAllTimers();
    expect(document.activeElement).toBe(other);
  });

  it('moves focus to the list when a dialog opened by the drawer had focus', () => {
    const view = render(tree(<ListLeaveHost isInList={true} withPortalDialog />));
    const modalButton = screen.getByRole('button', { name: 'modal action' });
    modalButton.focus();
    expect(document.activeElement).toBe(modalButton);

    // The dialog still stands as the list is to take the focus, so only the record of the drawer tells that it was inside.
    view.rerender(tree(<ListLeaveHost isInList={false} withPortalDialog onListLeave={() => {}} />));
    vi.runAllTimers();
    expect(document.activeElement).toBe(screen.getByTestId('list-target'));
  });
});
