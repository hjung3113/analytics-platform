import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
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

describe('DetailDrawer concealed focus reveal (DESIGN2 §6)', () => {
  it.each([
    ['selected tab (multi-tab)', true],
    ['panel (single-tab)', false],
  ] as const)('control goes while concealed, then reveal: nothing while concealed, then %s', async (_label, multiTab) => {
    let dropControl: (() => void) | undefined;
    function Body() {
      const [shown, setShown] = useState(true);
      dropControl = () => setShown(false);
      return shown ? <button type="button">임시 동작</button> : <p>대체됨</p>;
    }
    const tabs = multiTab
      ? [{ id: 'a', label: '속성', content: <Body /> }, { id: 'b', label: '이력', content: <p>이력</p> }]
      : [{ id: 'a', label: '속성', content: <Body /> }];
    const scene = (reading: boolean) => tree(
      <DetailRegions reading={reading}>
        <DetailDrawer title="상세" onClose={() => {}} tabs={tabs} />
      </DetailRegions>,
    );

    const view = render(scene(false));
    const dialog = await screen.findByRole('dialog');
    const control = within(dialog).getByRole('button', { name: '임시 동작' });
    control.focus();
    expect(document.activeElement).toBe(control);

    // Conceal: drawer hides/inerts the body. Model Chrome blurring an inert/hidden control to BODY.
    view.rerender(scene(true));
    control.blur();
    act(() => { dropControl?.(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(document.body);

    // Reveal: focus moves to the selected tab (or panel when single-tab).
    view.rerender(scene(false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const expected = multiTab
      ? within(dialog).getByRole('tab', { name: '속성', selected: true })
      : dialog;
    expect(document.activeElement).toBe(expected);
  });

  it('control hidden by concealment, then reveal: returns to the same control if nobody moved', async () => {
    const scene = (reading: boolean) => tree(
      <DetailRegions reading={reading}>
        <DetailDrawer
          title="상세"
          onClose={() => {}}
          tabs={[
            { id: 'a', label: '속성', content: <button type="button">유지 동작</button> },
            { id: 'b', label: '이력', content: <p>이력</p> },
          ]}
        />
      </DetailRegions>,
    );

    const view = render(scene(false));
    const dialog = await screen.findByRole('dialog');
    const control = within(dialog).getByRole('button', { name: '유지 동작' });
    control.focus();
    expect(document.activeElement).toBe(control);

    // Conceal: body is hidden and inert, Chrome drops focus to BODY.
    view.rerender(scene(true));
    control.blur();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(document.body);

    // Reveal: same control is usable again and nobody moved focus -> returns to the same control.
    view.rerender(scene(false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(control);
  });

  it('control hidden by concealment, user moves focus elsewhere before reveal: keeps user focus', async () => {
    const scene = (reading: boolean) => tree(
      <>
        <button type="button">바깥 버튼</button>
        <DetailRegions reading={reading}>
          <DetailDrawer
            title="상세"
            onClose={() => {}}
            tabs={[{ id: 'a', label: '속성', content: <button type="button">유지 동작</button> }]}
          />
        </DetailRegions>
      </>,
    );

    const view = render(scene(false));
    const dialog = await screen.findByRole('dialog');
    const control = within(dialog).getByRole('button', { name: '유지 동작' });
    control.focus();

    view.rerender(scene(true));
    control.blur();
    const outside = screen.getByRole('button', { name: '바깥 버튼' });
    fireEvent.focus(outside);
    outside.focus();

    view.rerender(scene(false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(outside);
  });
});
