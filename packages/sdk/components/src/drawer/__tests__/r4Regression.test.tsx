import { cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { DetailDrawer, type DetailDrawerTab } from '../DetailDrawer';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" />;
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('review round 4 drawer regressions', () => {
  it('C9: throws TypeError when DetailDrawer receives a sparse single-slot tabs array', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sparseTabs = new Array<DetailDrawerTab>(1);
    expect(() => render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <DetailPanelSlotProvider>
            <DetailDrawer title="Detail" onClose={() => {}} tabs={sparseTabs} />
            <SlotHost />
          </DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    )).toThrow(TypeError);
  });

  it('C9: renders missing notice without throwing when missing is true alongside a sparse single-slot tabs array', () => {
    const sparseTabs = new Array<DetailDrawerTab>(1);
    const props: Parameters<typeof DetailDrawer>[0] = { id: 'missing-1', onClose: () => {}, missing: true };
    Object.defineProperty(props, 'tabs', { value: sparseTabs, enumerable: true });
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <DetailPanelSlotProvider>
            <DetailDrawer {...props} />
            <SlotHost />
          </DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(screen.getByRole('button', { name: '선택 해제' })).toBeInTheDocument();
  });
});
