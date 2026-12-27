import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailDrawer } from '../DetailDrawer';
import { DetailRegions } from '../DetailRegions';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" />;
}

const tree = (ui: ReactNode) => (
  <I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}>
      <DetailPanelSlotProvider>{ui}<SlotHost /></DetailPanelSlotProvider>
    </PlatformProvider>
  </I18nProvider>
);

// Allow recovery to run when the assertion is that focus stays put.
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

describe('DetailDrawer focus ownership at close (#4819)', () => {
  const scene = ({ open = true, portal = true, reading = false, control = true, redirect = false }) => {
    const drawer = <DetailRegions reading={reading}><DetailDrawer title="상세" onClose={() => {}} focusOnOpen={false} tabs={[{ id: 'a', label: '속성', content: <>
      {control && <button type="button">본문</button>}
      {portal && createPortal(<button type="button">떠 있는 것</button>, document.body)}
    </> }]} /></DetailRegions>;
    return tree(<>
      <button type="button">여는 버튼</button><button type="button">바깥</button>
      {open && (redirect
        ? <div onFocusCapture={event => {
          if (event.target === screen.getByRole('button', { name: '떠 있는 것' })) screen.getByRole('button', { name: '바깥' }).focus();
        }}>{drawer}</div>
        : drawer)}
    </>);
  };

  it('C11: forwarded portal focus does not return to the opener at close', async () => {
    const view = render(scene({ open: false }));
    const opener = screen.getByRole('button', { name: '여는 버튼' });
    opener.focus();
    view.rerender(scene({ redirect: true }));
    await screen.findByRole('dialog');
    act(() => { screen.getByRole('button', { name: '떠 있는 것' }).focus(); });
    const outside = screen.getByRole('button', { name: '바깥' });
    expect(outside).toHaveFocus();
    const taken = vi.spyOn(opener, 'focus');
    view.rerender(scene({ open: false }));
    expect(taken).not.toHaveBeenCalled();
    expect(outside).toHaveFocus();
  });

  it.each([false, true])('C15: after a prevented outside press, return focus only if it is still inside (outside=%s)', async movedOutside => {
    const view = render(scene({ open: false }));
    const opener = screen.getByRole('button', { name: '여는 버튼' });
    opener.focus();
    view.rerender(scene({ portal: false }));
    const drawer = await screen.findByRole('dialog');
    const control = within(drawer).getByRole('button', { name: '본문' });
    act(() => { control.focus(); });
    const outside = screen.getByRole('button', { name: '바깥' });
    outside.addEventListener('pointerdown', event => event.preventDefault(), { once: true });
    expect(fireEvent.pointerDown(outside)).toBe(false);
    expect(control).toHaveFocus();
    if (movedOutside) act(() => { outside.focus(); });
    const taken = vi.spyOn(opener, 'focus');
    view.rerender(scene({ open: false }));
    if (movedOutside) {
      expect(taken).not.toHaveBeenCalled();
      expect(outside).toHaveFocus();
    } else {
      expect(taken).toHaveBeenCalled();
      expect(opener).toHaveFocus();
    }
  });

  it.each([['at once', false], ['later', true]])('C1: a portal goes, the person moves outside %s, the drawer closes: focus stays outside', async (_label, wait) => {
    const view = render(scene({ open: false }));
    act(() => { screen.getByRole('button', { name: '여는 버튼' }).focus(); });
    view.rerender(scene({}));
    await screen.findByRole('dialog');
    act(() => { screen.getByRole('button', { name: '떠 있는 것' }).focus(); });
    view.rerender(scene({ portal: false }));
    if (wait) await settle();
    const outside = screen.getByRole('button', { name: '바깥' });
    fireEvent.pointerDown(outside);
    act(() => { outside.focus(); });
    fireEvent.pointerUp(outside);
    // React puts focus back on `outside` when the commit ends, so the end state alone does not show a focus taken on the way.
    const taken = vi.spyOn(screen.getByRole('button', { name: '여는 버튼' }), 'focus');
    view.rerender(scene({ portal: false, open: false }));
    await settle();
    expect(outside).toHaveFocus();
    expect(taken).not.toHaveBeenCalled();
  });

  it('a read that hides the body for a moment gives focus back to the control', async () => {
    const view = render(scene({ portal: false }));
    const dialog = await screen.findByRole('dialog');
    const control = within(dialog).getByRole('button', { name: '본문' });
    act(() => { control.focus(); });
    const taken = vi.spyOn(dialog, 'focus');
    view.rerender(scene({ portal: false, reading: true }));
    act(() => { control.blur(); });
    await settle();
    expect(document.body).toHaveFocus();
    view.rerender(scene({ portal: false }));
    await waitFor(() => expect(control).toHaveFocus());
    expect(taken).not.toHaveBeenCalled();
  });

  it.each(['long', 'short'])('a %s read inside a visible drawer hands over or restores focus', async duration => {
    const scene = (reading: boolean) => tree(
      <DetailDrawer title="상세" onClose={() => {}} focusOnOpen={false} tabs={[{
        id: 'a', label: '속성', regions: {
          reading,
          body: reading ? <p>읽는 중</p> : <button type="button">본문</button>,
        },
      }]} />,
    );
    const view = render(scene(false));
    const dialog = await screen.findByRole('dialog');
    const control = within(dialog).getByRole('button', { name: '본문' });
    act(() => { control.focus(); });
    const taken = vi.spyOn(dialog, 'focus');
    view.rerender(scene(true));
    expect(dialog).toBeVisible();
    expect(control).not.toBeVisible();
    expect(control.closest('[inert]')).not.toBeNull();
    act(() => { control.blur(); });
    if (duration === 'long') {
      await settle();
      expect(dialog).toHaveFocus();
    }
    view.rerender(scene(false));
    await settle();
    if (duration === 'long') {
      expect(dialog).toHaveFocus();
    } else {
      expect(control).toHaveFocus();
      expect(taken).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['multiple tabs', true],
    ['one tab', false],
  ])('C21: outside wrapper inert while focused control goes (%s) recovers on release', async (_label, multiTab) => {
    const build = (shown: boolean) => tree(
      <DetailDrawer
        title="상세"
        onClose={() => {}}
        focusOnOpen={false}
        tabs={multiTab
          ? [
              { id: 'a', label: '속성', content: <>{shown && <button type="button">본문</button>}</> },
              { id: 'b', label: '이력', content: <p>이력</p> },
            ]
          : [{ id: 'a', label: '속성', content: <>{shown && <button type="button">본문</button>}</> }]}
      />,
    );
    const view = render(build(true));
    const dialog = await screen.findByRole('dialog');
    const wrapper = dialog.parentElement!;
    const control = within(dialog).getByRole('button', { name: '본문' });
    act(() => { control.focus(); });
    wrapper.setAttribute('inert', '');
    act(() => { control.blur(); });
    view.rerender(build(false));
    await settle();
    expect(document.body).toHaveFocus();

    wrapper.removeAttribute('inert');
    const expected = multiTab ? within(dialog).getByRole('tab', { selected: true }) : dialog;
    await waitFor(() => expect(expected).toHaveFocus());
  });
});
