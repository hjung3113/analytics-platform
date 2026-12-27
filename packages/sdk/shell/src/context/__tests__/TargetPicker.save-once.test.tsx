import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type SavedViewStore } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { TargetPicker } from '../TargetPicker';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('test'), space: spaceId('mars'), label: { ko: '검사', en: 'Test' }, icon: House }],
  menus: [{
    id: 'home', group: groupId('test'), path: '/', primary: true,
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view', requiresScope: true, context: { ...noContext, roomNames: 'apply', condition: 'apply' },
    pageType: 'overview', pageKeys: [], features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});

const baseGlobal = {
  scopeId: 'MEM', from: null, to: null, roomNames: null, lineNames: null, prcGroups: null,
  condition: null, selection: null, membershipBasis: null, lotIds: null, ppid: null, recipeIds: null, metricId: null, metricVersion: null,
} as const;

const facts = {
  version: '1',
  items: [
    { equipmentId: 'E1', room: 'PHOTO', axes: {} },
    { equipmentId: 'E2', room: 'ETCH', axes: {} },
  ],
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1100);
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['loseSave', 'throw'] as const)(
  'stores one custom group when the first save answer is lost (%s) and the user presses save again',
  async mode => {
    vi.stubGlobal('localStorage', memoryStorage());
    window.history.replaceState(null, '', '/?scopeId=MEM');
    const store = createFakeSavedViewStore();
    let wrappedStore: SavedViewStore = store;
    if (mode === 'loseSave') {
      store.loseSave = true;
    } else {
      let threwOnce = false;
      wrappedStore = {
        ...store,
        async save(input, opts) {
          const res = await store.save(input, opts);
          if (!threwOnce) {
            threwOnce = true;
            throw new Error('connection dropped after store');
          }
          return res;
        },
      };
    }

    const apply = vi.fn();
    const session = testSession(['platform:view']);
    render(
      <I18nProvider>
        <PlatformProvider
          registry={registry}
          savedViews={wrappedStore}
          adapter={testAdapter({ session: () => session, listEquipmentFacts: async () => facts })}
        >
          <TargetPicker global={baseGlobal} cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }} onChange={apply} />
        </PlatformProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '대상 전체' }));
    const dialog = await screen.findByRole('dialog', { name: '대상' });
    await within(dialog).findByRole('table');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /공정 2개/ })).toBeVisible());
    fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
    fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));

    fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Photo only' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('커스텀 조회 그룹을 저장하지 못했습니다.');
    expect(store.rows.size).toBe(1);

    if (mode === 'loseSave') store.loseSave = false;
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    const selected = await within(dialog).findByRole('checkbox', { name: 'Photo only' });
    await waitFor(() => expect(selected).toBeChecked());
    expect(store.rows.size).toBe(1);

    fireEvent.click(await within(dialog).findByRole('button', { name: '조건 적용 · 1대' }));
    expect(apply).toHaveBeenCalledWith({ roomNames: ['PHOTO'], condition: { customGroup: ['v1'] } });
  },
);
