import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { itemAt } from '../../itemAt';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailDrawer } from '../DetailDrawer';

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
const tree = (ui: ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>{ui}<SlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>;

/** A control with an inline tooltip that leaves the DOM on its blur, like DatePicker (03 #3991). */
function TooltipTrigger({ gone = false }: { gone?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    {gone ? null : <button type="button" aria-describedby={open ? 'tip' : undefined}
      onFocus={() => { setOpen(true); }} onBlur={() => { setOpen(false); }}>목표일</button>}
    {open && <span id="tip" role="tooltip">날짜를 고르세요</span>}
  </>;
}

/** A control that removes itself in its own native `blur` listener, like an inline editor or an editor menu. */
function SelfRemovingControl() {
  return <span ref={host => {
    if (!host) return undefined;
    const button = document.createElement('button');
    button.textContent = '임시 편집';
    button.addEventListener('blur', () => { button.remove(); });
    host.append(button);
    return () => { host.replaceChildren(); };
  }} />;
}

/**
 * jsdom moves focus in one synchronous step, so the observer never sees the moment between the outgoing
 * blur and the incoming focus. Model it: from here on `document.activeElement` reads `body` until restored.
 */
function focusIsBetweenControls() {
  return vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
}

describe('DetailDrawer focus recovery during a focus move (#3991)', () => {
  it('툴팁이 사라져도 Tab 순서가 이어진다', async () => {
    render(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" onClose={() => {}}
      tabs={[{ id: 'a', label: '속성', content: <><TooltipTrigger /><button type="button">다음</button></> }]} />));
    const dialog = await screen.findByRole('dialog');
    const trigger = within(dialog).getByRole('button', { name: '목표일' });
    const next = within(dialog).getByRole('button', { name: '다음' });
    fireEvent.focus(trigger);
    expect(within(dialog).getByRole('tooltip')).toBeInTheDocument();
    fireEvent.blur(trigger, { relatedTarget: next });
    expect(within(dialog).queryByRole('tooltip')).toBeNull();

    const between = focusIsBetweenControls();
    await act(async () => { await Promise.resolve(); });
    between.mockRestore();
    const taken = vi.spyOn(dialog, 'focus');
    act(() => { next.focus(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(next).toHaveFocus();
    expect(taken).not.toHaveBeenCalled();
  });

  it('keeps the move when the outgoing control removes itself in a native blur listener', async () => {
    render(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" onClose={() => {}}
      tabs={[{ id: 'a', label: '속성', content: <><SelfRemovingControl /><button type="button">다음</button></> }]} />));
    const dialog = await screen.findByRole('dialog');
    const leaving = within(dialog).getByRole('button', { name: '임시 편집' });
    fireEvent.focus(leaving);

    const between = focusIsBetweenControls();
    // A bare `blur`: the browser runs the control's own listener and the observer before it sends `focusout`.
    await act(async () => {
      leaving.dispatchEvent(new FocusEvent('blur', { relatedTarget: within(dialog).getByRole('button', { name: '다음' }) }));
      await Promise.resolve();
    });
    between.mockRestore();
    expect(within(dialog).queryByRole('button', { name: '임시 편집' })).toBeNull();
    const next = within(dialog).getByRole('button', { name: '다음' });
    const taken = vi.spyOn(dialog, 'focus');
    act(() => { next.focus(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(next).toHaveFocus();
    expect(taken).not.toHaveBeenCalled();
  });

  it('moves focus back into the drawer when the focused control is removed without a destination', async () => {
    const { rerender } = render(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" onClose={() => {}}
      tabs={[{ id: 'a', label: '속성', content: <TooltipTrigger /> }]} />));
    const dialog = await screen.findByRole('dialog');
    fireEvent.focus(within(dialog).getByRole('button', { name: '목표일' }));
    const between = focusIsBetweenControls();
    rerender(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" onClose={() => {}}
      tabs={[{ id: 'a', label: '속성', content: <TooltipTrigger gone /> }]} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    between.mockRestore();
    expect(dialog).toHaveFocus();
  });

  it('moves focus back into the drawer when the destination of the move can no longer hold it', async () => {
    const { rerender } = render(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" onClose={() => {}}
      tabs={[{ id: 'a', label: '속성', content: <><TooltipTrigger /><TooltipTrigger /></> }]} />));
    const dialog = await screen.findByRole('dialog');
    const triggers = within(dialog).getAllByRole('button', { name: '목표일' });
    fireEvent.focus(itemAt(triggers, 0));
    fireEvent.blur(itemAt(triggers, 0), { relatedTarget: itemAt(triggers, 1) });
    const between = focusIsBetweenControls();
    rerender(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" onClose={() => {}}
      tabs={[{ id: 'a', label: '속성', content: <><TooltipTrigger /><TooltipTrigger gone /></> }]} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    between.mockRestore();
    expect(dialog).toHaveFocus();
  });
});
