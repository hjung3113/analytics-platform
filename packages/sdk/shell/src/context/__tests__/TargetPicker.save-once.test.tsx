import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { buildQuery, defineEndpoint, groupId, spaceId, type ApiResponse, type MenuQuery, type SavedViewStore } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '@ap/kernel/testing';
import { TargetPicker } from '../TargetPicker';
import { CONDITION_MESSAGES } from '../text';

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

const MSG_SAVE_FAILED = '커스텀 조회 그룹을 저장하지 못했습니다.';
const MSG_SAVE_UNKNOWN = '저장됐는지 확인하지 못했습니다. 입력은 그대로이니 다시 시도하세요.';
const MSG_SHARE_FAILED = '그룹은 저장했지만 공유 대상은 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요.';
const MSG_SHARE_UNKNOWN = '그룹은 저장했지만 공유 대상이 바뀌었는지 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.';
const MSG_GROUP_LIST_STALE = CONDITION_MESSAGES.targetGroupListStale.ko;
const MSG_GROUP_LIST_ERROR = CONDITION_MESSAGES.targetGroupListError.ko;
const MSG_AS_OF_NOTE = CONDITION_MESSAGES.targetAsOfNote.ko;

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
    const listReadsBefore = store.reads.filter(r => r === 'list').length;
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('Photo only');
    expect(within(dialog).getByRole('radio', { name: '나만' })).toBeChecked();
    await waitFor(() => expect(store.reads.filter(r => r === 'list').length).toBeGreaterThan(listReadsBefore));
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

const shareGroups = [
  { group: { id: 'ops', kind: 'custom' as const, name: 'Ops', memberCount: 1 }, members: [], capabilities: { canView: true, canEditMembers: false, canRename: false, canDelete: false } },
  { group: { id: 'eng', kind: 'custom' as const, name: 'Eng', memberCount: 1 }, members: [], capabilities: { canView: true, canEditMembers: false, canRename: false, canDelete: false } },
];

async function openPhotoSaveForm(store: SavedViewStore, scopeId = 'MEM') {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', `/?scopeId=${scopeId}`);
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session, listEquipmentFacts: async () => facts });
  const ui = render(
    <I18nProvider>
      <PlatformProvider
        registry={registry}
        savedViews={store}
        adapter={adapter}
      >
        <TargetPicker global={{ ...baseGlobal, scopeId }} cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }} onChange={vi.fn()} />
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
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Photo shared' } });
  return { dialog, ui, adapter };
}

it('makes only save for private and save+setVisibility for a shared group on a first press that succeeds', async () => {
  const privateStore = createFakeSavedViewStore();
  privateStore.groups = shareGroups;
  const { dialog: d1 } = await openPhotoSaveForm(privateStore);
  await within(d1).findByRole('radio', { name: '공유 그룹 · Ops' });
  fireEvent.click(within(d1).getByRole('button', { name: '저장' }));
  expect(await within(d1).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(privateStore.calls).toEqual(['save']);
  expect(privateStore.reads.filter(r => r === 'get')).toEqual([]);

  cleanup();

  const sharedStore = createFakeSavedViewStore();
  sharedStore.groups = shareGroups;
  const { dialog: d2 } = await openPhotoSaveForm(sharedStore);
  fireEvent.click(await within(d2).findByRole('radio', { name: '공유 그룹 · Ops' }));
  fireEvent.click(within(d2).getByRole('button', { name: '저장' }));
  expect(await within(d2).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(sharedStore.calls).toEqual(['save', 'setVisibility']);
  expect(sharedStore.reads.filter(r => r === 'get')).toEqual([]);
});

it.each([
  { nextRadio: '공유 그룹 · Eng', initialVisibility: { kind: 'private' as const }, expectedVisibility: { kind: 'groups' as const, groupIds: ['eng'] } },
  { nextRadio: '나만', initialVisibility: { kind: 'groups' as const, groupIds: ['ops'] }, expectedVisibility: { kind: 'private' as const } },
])(
  'shares the already-saved group to the newly chosen visibility ($nextRadio) at the freshly read version without saving again',
  async ({ nextRadio, initialVisibility, expectedVisibility }) => {
    const store = createFakeSavedViewStore();
    store.groups = shareGroups;
    store.failShare = true;
    const setVisibilitySpy = vi.spyOn(store, 'setVisibility');

    const { dialog } = await openPhotoSaveForm(store);
    fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);
    expect(store.rows.size).toBe(1);

    // Advance stored version and set stored visibility before the second press.
    const stored = store.rows.get('v1')!;
    store.rows.set('v1', { ...stored, version: 4, visibility: initialVisibility });
    store.failShare = false;
    setVisibilitySpy.mockClear();

    fireEvent.click(within(dialog).getByRole('radio', { name: nextRadio }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    expect(store.rows.size).toBe(1);
    expect(store.calls).toEqual(['save', 'setVisibility', 'setVisibility']);
    expect(store.reads.filter(r => r === 'get')).toHaveLength(1);
    expect(setVisibilitySpy).toHaveBeenCalledWith('v1', expectedVisibility, { expectedVersion: 4 });
    expect(store.rows.get('v1')?.visibility).toEqual(expectedVisibility);
  },
);

it.each([
  { label: 'private on a private group', nextRadio: '나만', storedVisibility: { kind: 'private' as const } },
  { label: 'shared group already applied', nextRadio: '공유 그룹 · Ops', storedVisibility: { kind: 'groups' as const, groupIds: ['ops'] } },
])(
  'performs no write when the remembered group already has the wanted visibility ($label)',
  async ({ nextRadio, storedVisibility }) => {
    const store = createFakeSavedViewStore();
    store.groups = shareGroups;
    store.failShare = true;

    const { dialog } = await openPhotoSaveForm(store);
    fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);

    const stored = store.rows.get('v1')!;
    store.rows.set('v1', { ...stored, version: 2, visibility: storedVisibility });
    store.failShare = false;
    const callsBefore = store.calls.length;

    fireEvent.click(within(dialog).getByRole('radio', { name: nextRadio }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    expect(store.rows.size).toBe(1);
    expect(store.reads.filter(r => r === 'get')).toHaveLength(1);
    expect(store.calls.slice(callsBefore)).toEqual([]);
    expect(store.rows.get('v1')?.visibility).toEqual(storedVisibility);
  },
);

it.each(['공유 그룹 · Ops', '나만'] as const)(
  'fails and forgets the remembered group when deleted elsewhere (%s), so the next press saves a new group',
  async nextRadio => {
    const store = createFakeSavedViewStore();
    store.groups = shareGroups;
    store.failShare = true;

    const { dialog } = await openPhotoSaveForm(store);
    fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);
    expect(store.rows.size).toBe(1);

    store.rows.delete('v1');
    store.failShare = false;
    const callsBeforeSecond = store.calls.length;

    fireEvent.click(within(dialog).getByRole('radio', { name: nextRadio }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_FAILED);
    expect(store.reads.filter(r => r === 'get')).toHaveLength(1);
    expect(store.calls.slice(callsBeforeSecond)).toEqual([]);
    expect(store.rows.size).toBe(0);

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    expect(store.rows.size).toBe(1);
    expect(store.rows.has('v2')).toBe(true);
    expect(store.rows.get('v2')?.visibility).toEqual(
      nextRadio === '나만' ? { kind: 'private' } : { kind: 'groups', groupIds: ['ops'] },
    );
  },
);

it.each(['failGet', 'denied'] as const)(
  'fails and keeps the remembered group when reading it fails (%s)',
  async failure => {
    const store = createFakeSavedViewStore();
    store.groups = shareGroups;
    store.failShare = true;

    const { dialog } = await openPhotoSaveForm(store);
    fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);

    store.failShare = false;
    if (failure === 'failGet') store.failGet = true;
    else store.denied.add('v1');

    fireEvent.click(within(dialog).getByRole('radio', { name: '나만' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);
    expect(store.calls).toEqual(['save', 'setVisibility']);

    store.failGet = false;
    store.denied.delete('v1');

    fireEvent.click(within(dialog).getByRole('radio', { name: '공유 그룹 · Eng' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    expect(store.rows.size).toBe(1);
    expect(store.calls).toEqual(['save', 'setVisibility', 'setVisibility']);
    expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'groups', groupIds: ['eng'] });
  },
);

it.each(['name', 'target', 'scope'] as const)(
  'saves a new group when %s changes after a failed share',
  async change => {
    const store = createFakeSavedViewStore();
    store.groups = shareGroups;
    store.failShare = true;

    const { dialog, ui, adapter } = await openPhotoSaveForm(store);
    fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);
    expect(store.rows.size).toBe(1);

    store.failShare = false;
    if (change === 'name') {
      fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Photo renamed' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
      expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    } else if (change === 'target') {
      fireEvent.click(within(within(dialog).getByRole('button', { name: 'ETCH만 선택' })).getByText('ETCH'));
      fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
      expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    } else {
      window.history.replaceState(null, '', '/?scopeId=FDRY');
      window.dispatchEvent(new PopStateEvent('popstate'));
      ui.rerender(
        <I18nProvider>
          <PlatformProvider
            registry={registry}
            savedViews={store}
            adapter={adapter}
          >
            <TargetPicker global={{ ...baseGlobal, scopeId: 'FDRY' }} cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }} onChange={vi.fn()} />
          </PlatformProvider>
        </I18nProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: '대상 전체' }));
      const nextDialog = await screen.findByRole('dialog', { name: '대상' });
      await within(nextDialog).findByRole('table');
      await waitFor(() => expect(within(nextDialog).getByRole('button', { name: /공정 2개/ })).toBeVisible());
      fireEvent.click(within(nextDialog).getByRole('button', { name: /공정 2개/ }));
      fireEvent.click(within(within(nextDialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
      fireEvent.click(within(nextDialog).getByRole('button', { name: '그룹으로 저장' }));
      fireEvent.change(within(nextDialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Photo shared' } });
      fireEvent.click(await within(nextDialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
      fireEvent.click(within(nextDialog).getByRole('button', { name: '저장' }));
      expect(await within(nextDialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    }
    expect(store.rows.size).toBe(2);
  },
);

it('applies wanted private visibility when a repeated save returns a non-private group', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.loseSave = true;
  const setVisibilitySpy = vi.spyOn(store, 'setVisibility');

  const { dialog } = await openPhotoSaveForm(store);
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  expect(store.rows.size).toBe(1);

  const stored = store.rows.get('v1')!;
  store.rows.set('v1', { ...stored, version: 3, visibility: { kind: 'groups', groupIds: ['ops'] } });
  store.loseSave = false;

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(store.rows.size).toBe(1);
  expect(setVisibilitySpy).toHaveBeenCalledWith('v1', { kind: 'private' }, { expectedVersion: 3 });
  expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'private' });
});

it.each([
  { label: 'refused share (forbidden)', fault: async () => ({ ok: false as const, reason: 'forbidden' as const }), expected: MSG_SHARE_FAILED },
  { label: 'lost share (unavailable)', fault: async () => ({ ok: false as const, reason: 'unavailable' as const }), expected: MSG_SHARE_UNKNOWN },
  { label: 'lost share (throw)', fault: async () => { throw new Error('network dropped'); }, expected: MSG_SHARE_UNKNOWN },
])(
  'shows distinct outcome text on $label, keeps name and chosen target, and next press sends only share',
  async ({ fault, expected }) => {
    const store = createFakeSavedViewStore();
    store.groups = shareGroups;
    const realSetVisibility = store.setVisibility.bind(store);
    let failOnce = true;
    store.setVisibility = async (...args) => {
      if (failOnce) {
        failOnce = false;
        return fault();
      }
      return realSetVisibility(...args);
    };

    const { dialog } = await openPhotoSaveForm(store);
    const opsRadio = await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' });
    fireEvent.click(opsRadio);
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(expected);
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('Photo shared');
    expect(within(dialog).getByRole('radio', { name: '공유 그룹 · Ops' })).toBeChecked();
    expect(store.rows.size).toBe(1);
    expect(store.calls.filter(c => c === 'save')).toHaveLength(1);

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
    expect(store.rows.size).toBe(1);
    expect(store.calls.filter(c => c === 'save')).toHaveLength(1);
    expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'groups', groupIds: ['ops'] });
  },
);

it('shows save-failed when the store refuses the save', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  const realSave = store.save.bind(store);
  store.save = async () => ({ ok: false, reason: 'forbidden' });

  const { dialog } = await openPhotoSaveForm(store);
  const listReadsBefore = store.reads.filter(r => r === 'list').length;
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_FAILED);
  expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveValue('Photo shared');
  expect(store.rows.size).toBe(0);
  expect(store.reads.filter(r => r === 'list').length).toBe(listReadsBefore);
  store.save = realSave;
});

async function reopenPhotoSaveForm(name = 'Photo shared') {
  fireEvent.click(screen.getByRole('button', { name: '대상 전체' }));
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  await within(dialog).findByRole('table');
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /공정 2개/ })).toBeVisible());
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: name } });
  return dialog;
}

it('starts fresh after closing and reopening following an unknown save', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.loseSave = true;

  const { dialog } = await openPhotoSaveForm(store);
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  expect(store.rows.size).toBe(1);

  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  store.loseSave = false;
  const nextDialog = await reopenPhotoSaveForm('Photo shared');
  fireEvent.click(within(nextDialog).getByRole('button', { name: '저장' }));
  expect(await within(nextDialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(store.rows.size).toBe(2);
});

it('starts fresh after closing and reopening following a failed share', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.failShare = true;

  const { dialog } = await openPhotoSaveForm(store);
  fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SHARE_UNKNOWN);
  expect(store.rows.size).toBe(1);
  expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'private' });

  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  store.failShare = false;
  const nextDialog = await reopenPhotoSaveForm('Photo shared');
  fireEvent.click(await within(nextDialog).findByRole('radio', { name: '공유 그룹 · Eng' }));
  fireEvent.click(within(nextDialog).getByRole('button', { name: '저장' }));
  expect(await within(nextDialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(store.rows.size).toBe(2);
  expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'private' });
  expect(store.rows.get('v2')?.visibility).toEqual({ kind: 'groups', groupIds: ['eng'] });
});

it('finishes the share of a save whose dialog was closed, and its late answer changes nothing in the newly opened dialog', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  let releaseFirstSave: (() => void) | null = null;
  const realSave = store.save.bind(store);
  let holdNext = true;
  store.save = async (...args) => {
    if (holdNext) {
      holdNext = false;
      const res = await realSave(...args);
      await new Promise<void>(resolve => { releaseFirstSave = resolve; });
      return res;
    }
    return realSave(...args);
  };

  const { dialog } = await openPhotoSaveForm(store);
  fireEvent.click(await within(dialog).findByRole('radio', { name: '공유 그룹 · Ops' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  await waitFor(() => expect(releaseFirstSave).not.toBeNull());

  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  const nextDialog = await reopenPhotoSaveForm('Photo shared');
  releaseFirstSave!();
  await waitFor(() => expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'groups', groupIds: ['ops'] }));
  await new Promise(resolve => setTimeout(resolve, 20));

  expect(within(nextDialog).queryByRole('alert')).toBeNull();
  expect(within(nextDialog).queryByText('그룹을 저장했습니다.')).toBeNull();
  expect(store.calls).toEqual(['save', 'setVisibility']);

  fireEvent.click(await within(nextDialog).findByRole('radio', { name: '공유 그룹 · Eng' }));
  fireEvent.click(within(nextDialog).getByRole('button', { name: '저장' }));
  expect(await within(nextDialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(store.rows.size).toBe(2);
  expect(store.rows.get('v1')?.visibility).toEqual({ kind: 'groups', groupIds: ['ops'] });
  expect(store.rows.get('v2')?.visibility).toEqual({ kind: 'groups', groupIds: ['eng'] });
});

it('offers the committed group when the initial list read was in flight before an unknown save and settles late', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.loseSave = true;
  const realList = store.list.bind(store);
  let releaseFirstList: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 1) {
      await new Promise<void>(resolve => { releaseFirstList = resolve; });
    }
    return snapshot;
  };

  const { dialog } = await openPhotoSaveForm(store);
  await waitFor(() => expect(releaseFirstList).not.toBeNull());

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  expect(store.rows.size).toBe(1);

  releaseFirstList!();
  await waitFor(() => expect(listCall).toBeGreaterThanOrEqual(2));

  fireEvent.click(within(dialog).getByRole('button', { name: /커스텀 조회 그룹/ }));
  expect(await within(dialog).findByRole('checkbox', { name: 'Photo shared' })).toBeVisible();
});

it('keeps both groups offered when a post-unknown refresh settles after a later successful save', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.loseSave = true;
  const realList = store.list.bind(store);
  let releaseRefreshList: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 2) {
      await new Promise<void>(resolve => { releaseRefreshList = resolve; });
    }
    return snapshot;
  };

  const { dialog } = await openPhotoSaveForm(store);
  await waitFor(() => expect(listCall).toBe(1));

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(releaseRefreshList).not.toBeNull());

  store.loseSave = false;
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Photo second' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();

  releaseRefreshList!();
  await waitFor(() => expect(listCall).toBeGreaterThanOrEqual(3));

  expect(await within(dialog).findByRole('checkbox', { name: 'Photo shared' })).toBeVisible();
  const second = await within(dialog).findByRole('checkbox', { name: 'Photo second' });
  expect(second).toBeVisible();
  expect(second).toBeChecked();
});

it('reserves one message line directly under the input row in the open save form', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.loseSave = true;

  const { dialog } = await openPhotoSaveForm(store);
  const nameInput = within(dialog).getByRole('textbox', { name: '이름' });
  const form = nameInput.closest('form');
  expect(form).not.toBeNull();
  const children = Array.from(form!.children);
  expect(children).toHaveLength(2);
  expect(children[0]?.tagName).toBe('FIELDSET');
  const messageLine = children[1] as HTMLElement;
  expect(messageLine.textContent).toBe('');

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  const alert = await within(dialog).findByRole('alert');
  expect(messageLine.contains(alert)).toBe(true);

  store.loseSave = false;
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  const status = await within(dialog).findByText('그룹을 저장했습니다.');
  expect(messageLine.contains(status)).toBe(true);
});

it('offers the just-saved group with name and member count while both the initial and replacement list reads are held', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
  ]);
  store.groups = shareGroups;
  const realList = store.list.bind(store);
  let releaseFirstList: (() => void) | null = null;
  let releaseSecondList: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 1) await new Promise<void>(resolve => { releaseFirstList = resolve; });
    if (call === 2) await new Promise<void>(resolve => { releaseSecondList = resolve; });
    return snapshot;
  };

  const { dialog } = await openPhotoSaveForm(store);
  await waitFor(() => expect(releaseFirstList).not.toBeNull());

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();

  releaseFirstList!();
  await waitFor(() => expect(releaseSecondList).not.toBeNull());

  const groupFacetRegion = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  const savedCheckbox = await within(groupFacetRegion).findByRole('checkbox', { name: 'Photo shared' });
  expect(savedCheckbox).toBeVisible();
  expect(savedCheckbox).toBeChecked();
  expect(within(groupFacetRegion).getByText('1대')).toBeVisible();
  expect(within(dialog).getByRole('cell', { name: 'E1' })).toBeVisible();

  releaseSecondList!();
  expect(await within(groupFacetRegion).findByRole('checkbox', { name: 'Existing group' })).toBeVisible();
  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'Photo shared' })).toBeChecked();
});

it('shows only the disabled reason while it stands and restores the earlier save failure when saving is possible again', async () => {
  const store = createFakeSavedViewStore();
  store.groups = shareGroups;
  store.loseSave = true;

  const { dialog } = await openPhotoSaveForm(store);

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  expect(within(dialog).queryByRole('note')).toBeNull();

  const photoCheckbox = within(dialog).getByRole('checkbox', { name: 'PHOTO' });
  fireEvent.click(photoCheckbox);

  expect(await within(dialog).findByRole('note')).toHaveTextContent(CONDITION_MESSAGES.targetGroupAllOff.ko);
  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled();

  fireEvent.click(photoCheckbox);

  expect(within(dialog).queryByRole('note')).toBeNull();
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  expect(within(dialog).getByRole('button', { name: '저장' })).toBeEnabled();
});

it('keeps an existing group offered when a lost-save reread fails and recovers the full list on the next successful save', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
  ]);
  store.groups = shareGroups;
  store.loseSave = true;
  const realList = store.list.bind(store);
  let rejectSecondList: ((reason?: unknown) => void) | null = null;
  let releaseThirdList: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 2) {
      return new Promise((_, reject) => { rejectSecondList = reject; });
    }
    const snapshot = await realList(input);
    if (call === 3) {
      await new Promise<void>(resolve => { releaseThirdList = resolve; });
    }
    return snapshot;
  };

  const { dialog } = await openPhotoSaveForm(store);
  await waitFor(() => expect(listCall).toBe(1));
  fireEvent.click(within(dialog).getByRole('button', { name: /커스텀 조회 그룹/ }));
  const groupFacetRegion = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  expect(await within(groupFacetRegion).findByRole('checkbox', { name: 'Existing group' })).toBeVisible();

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(rejectSecondList).not.toBeNull());
  rejectSecondList!(new Error('server unreachable'));
  await waitFor(() => expect(listCall).toBe(2));
  await new Promise(resolve => setTimeout(resolve, 20));

  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'Existing group' })).toBeVisible();

  store.loseSave = false;
  store.rows.set('g-server', testSavedView({ id: 'g-server', kind: 'custom-group', name: 'Server group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }));
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  await waitFor(() => expect(releaseThirdList).not.toBeNull());

  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'Existing group' })).toBeVisible();
  const savedCheckbox = within(groupFacetRegion).getByRole('checkbox', { name: 'Photo shared' });
  expect(savedCheckbox).toBeVisible();
  expect(savedCheckbox).toBeChecked();
  expect(within(groupFacetRegion).queryByRole('checkbox', { name: 'Server group' })).toBeNull();

  releaseThirdList!();
  expect(await within(groupFacetRegion).findByRole('checkbox', { name: 'Server group' })).toBeVisible();
  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'Existing group' })).toBeVisible();
  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'Photo shared' })).toBeChecked();
  expect(listCall).toBeGreaterThanOrEqual(3);
});

it('shows the older-list note when a lost-save reread fails with an existing group and clears it after recovery', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
  ]);
  store.groups = shareGroups;
  store.loseSave = true;
  const realList = store.list.bind(store);
  let rejectSecondList: ((reason?: unknown) => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 2) return new Promise((_, reject) => { rejectSecondList = reject; });
    return realList(input);
  };

  const { dialog } = await openPhotoSaveForm(store);
  await waitFor(() => expect(listCall).toBe(1));
  fireEvent.click(within(dialog).getByRole('button', { name: /커스텀 조회 그룹/ }));
  const groupFacetRegion = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  expect(await within(groupFacetRegion).findByRole('checkbox', { name: 'Existing group' })).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();

  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  const alert = await within(dialog).findByRole('alert');
  expect(alert).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(rejectSecondList).not.toBeNull());
  rejectSecondList!(new Error('server unreachable'));

  expect(await within(dialog).findByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'Existing group' })).toBeVisible();
  const form = within(dialog).getByRole('textbox', { name: '이름' }).closest('form')!;
  expect(form.contains(alert)).toBe(true);
  expect(form.contains(within(dialog).getByText(MSG_GROUP_LIST_STALE))).toBe(false);

  store.loseSave = false;
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  await waitFor(() => expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull());
});

it('shows the could-not-load note when the initial group list read fails, even with a blocked selected ID', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const store = createFakeSavedViewStore();
  store.list = async () => { throw new Error('server unreachable'); };
  const session = testSession(['platform:view']);
  render(
    <I18nProvider>
      <PlatformProvider
        registry={registry}
        savedViews={store}
        adapter={testAdapter({ session: () => session, listEquipmentFacts: async () => facts })}
      >
        <TargetPicker
          global={{ ...baseGlobal, condition: { customGroup: ['g-blocked'] } }}
          cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }}
          onChange={vi.fn()}
        />
      </PlatformProvider>
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: /^대상 조건/ }));
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  expect(await within(dialog).findByText(MSG_GROUP_LIST_ERROR)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
});

it('shows both the group list notice and the asOf note when both apply, with the list notice first', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const store = createFakeSavedViewStore();
  store.list = async () => { throw new Error('server unreachable'); };
  const session = testSession(['platform:view']);
  render(
    <I18nProvider>
      <PlatformProvider
        registry={registry}
        savedViews={store}
        adapter={testAdapter({ session: () => session, listEquipmentFacts: async () => facts })}
      >
        <TargetPicker
          global={{ ...baseGlobal, membershipBasis: 'asOf' }}
          cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }}
          onChange={vi.fn()}
        />
      </PlatformProvider>
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: /^대상/ }));
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  const listNotice = await within(dialog).findByText(MSG_GROUP_LIST_ERROR);
  const asOfNotice = within(dialog).getByText(MSG_AS_OF_NOTE);
  expect(listNotice).toBeVisible();
  expect(asOfNotice).toBeVisible();
  expect(Boolean(listNotice.compareDocumentPosition(asOfNotice) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
});

it('screen table: first read failed then a group saved offers the saved group, reads missing ID as unavailable, and keeps the could-not-load note', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const store = createFakeSavedViewStore();
  const realList = store.list.bind(store);
  let releaseSecondList: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 1) throw new Error('server unreachable');
    const snapshot = await realList(input);
    if (call === 2) await new Promise<void>(resolve => { releaseSecondList = resolve; });
    return snapshot;
  };
  const session = testSession(['platform:view']);
  render(
    <I18nProvider>
      <PlatformProvider
        registry={registry}
        savedViews={store}
        adapter={testAdapter({ session: () => session, listEquipmentFacts: async () => facts })}
      >
        <TargetPicker
          global={{ ...baseGlobal, condition: { customGroup: ['g-missing'] } }}
          cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }}
          onChange={vi.fn()}
        />
      </PlatformProvider>
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: /^대상 조건/ }));
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  await within(dialog).findByRole('table');
  expect(await within(dialog).findByText(MSG_GROUP_LIST_ERROR)).toBeVisible();

  const groupFacetRegion = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  expect(within(groupFacetRegion).getByRole('checkbox', { name: 'g-missing · 불러오지 못함' })).toBeChecked();
  fireEvent.click(within(dialog).getAllByRole('button', { name: '모두 지우기' })[0]!);
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /공정 2개/ })).toBeVisible());
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Saved after error' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  await waitFor(() => expect(releaseSecondList).not.toBeNull());

  const savedGroupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  expect(within(savedGroupFacet).getByRole('checkbox', { name: 'Saved after error' })).toBeChecked();
  expect(within(savedGroupFacet).getByRole('checkbox', { name: 'g-missing · 불러오지 못함' })).toBeVisible();
  expect(within(dialog).getByText(MSG_GROUP_LIST_ERROR)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();

  releaseSecondList!();
  await waitFor(() => expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull());
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(savedGroupFacet).getByRole('checkbox', { name: 'Saved after error' })).toBeChecked();
  expect(within(savedGroupFacet).getByRole('checkbox', { name: 'g-missing · 없는 그룹' })).toBeVisible();
});

const facetOptionLabels = (region: HTMLElement) => within(region)
  .queryAllByRole('checkbox')
  .map(el => el.getAttribute('aria-label'))
  .filter(label => label !== '전체');

async function openTargetDialogWithGroups(store: SavedViewStore, selectedGroupIds: readonly string[] | null) {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const session = testSession(['platform:view']);
  render(
    <I18nProvider>
      <PlatformProvider
        registry={registry}
        savedViews={store}
        adapter={testAdapter({ session: () => session, listEquipmentFacts: async () => facts })}
      >
        <TargetPicker
          global={{ ...baseGlobal, condition: selectedGroupIds ? { customGroup: selectedGroupIds } : null }}
          cap={{ ...noContext, roomNames: 'apply', condition: 'apply' }}
          onChange={vi.fn()}
        />
      </PlatformProvider>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: selectedGroupIds ? /^대상 조건/ : '대상 전체' }));
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  await within(dialog).findByRole('table');
  return dialog;
}

it('screen table: first read out offers nothing then saved groups, reads missing ID as loading, and shows no note', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
  ]);
  const realList = store.list.bind(store);
  let releaseFirst: (() => void) | null = null;
  let releaseSecond: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    return snapshot;
  };

  const dialog = await openTargetDialogWithGroups(store, ['g-missing']);
  await waitFor(() => expect(releaseFirst).not.toBeNull());

  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  expect(facetOptionLabels(groupFacet)).toEqual(['g-missing · 불러오는 중']);
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  fireEvent.click(within(dialog).getAllByRole('button', { name: '모두 지우기' })[0]!);
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Saved while loading' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(facetOptionLabels(groupFacet)).toEqual(['Saved while loading', 'g-missing · 불러오는 중']);
  expect(within(groupFacet).getByRole('checkbox', { name: 'Saved while loading' })).toBeChecked();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  releaseFirst!();
  await waitFor(() => expect(releaseSecond).not.toBeNull());
  releaseSecond!();
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'Saved while loading', 'g-missing · 없는 그룹']));
});

it('screen table: fresh offers the list, reads missing or denied IDs by reason, and shows no note', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
    testSavedView({ id: 'g-other', kind: 'custom-group', name: 'Other scope', savedScopeId: 'FDRY', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  store.list = async input => [...await realList(input), { id: 'g-denied', denied: true, reason: 'forbidden' }];

  const dialog = await openTargetDialogWithGroups(store, ['g-missing', 'g-other', 'g-denied']);
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual([
    'Existing group',
    'g-other · 다른 Scope 그룹',
    'g-denied · 볼 권한 없음',
    'g-missing · 없는 그룹',
  ]));
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
});

it('screen table: fresh reading again after an unknown save keeps the last list and newly saved groups, reads missing ID as fresh, and shows only the save-unknown alert', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
  ]);
  store.loseSave = true;
  const realList = store.list.bind(store);
  let releaseSecond: (() => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    const snapshot = await realList(input);
    if (call === 2) await new Promise<void>(resolve => { releaseSecond = resolve; });
    if (call === 3) await new Promise<void>(resolve => { releaseThird = resolve; });
    return snapshot;
  };

  const dialog = await openTargetDialogWithGroups(store, ['g-missing']);
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-missing · 없는 그룹']));

  fireEvent.click(within(dialog).getAllByRole('button', { name: '모두 지우기' })[0]!);
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Unknown group' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(releaseSecond).not.toBeNull());
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-missing · 없는 그룹']);
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  store.loseSave = false;
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Saved during reread' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'Saved during reread', 'g-missing · 없는 그룹']);
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  releaseSecond!();
  await waitFor(() => expect(releaseThird).not.toBeNull());
  releaseThird!();
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toContain('Unknown group'));
});

it('screen table: reading again failed with groups shows the stale note and unavailable ID, keeps them while reading once more, and clears on recovery', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
  ]);
  store.loseSave = true;
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 2) return new Promise((_, reject) => { rejectSecond = reject; });
    const snapshot = await realList(input);
    if (call === 3) await new Promise<void>(resolve => { releaseThird = resolve; });
    return snapshot;
  };

  const dialog = await openTargetDialogWithGroups(store, ['g-missing']);
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-missing · 없는 그룹']));

  fireEvent.click(within(dialog).getAllByRole('button', { name: '모두 지우기' })[0]!);
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Lost group' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  rejectSecond!(new Error('server unreachable'));

  expect(await within(dialog).findByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-missing · 불러오지 못함']);

  store.loseSave = false;
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Saved while errored' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  await waitFor(() => expect(releaseThird).not.toBeNull());

  expect(within(dialog).getByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'Saved while errored', 'g-missing · 불러오지 못함']);

  releaseThird!();
  await waitFor(() => expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull());
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'Lost group', 'Saved while errored', 'g-missing · 없는 그룹']);
});

it('screen table: first read failed offers nothing, reads missing ID as unavailable, and shows the could-not-load note', async () => {
  const store = createFakeSavedViewStore();
  store.list = async () => { throw new Error('server unreachable'); };

  const dialog = await openTargetDialogWithGroups(store, ['g-missing']);
  expect(await within(dialog).findByText(MSG_GROUP_LIST_ERROR)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  expect(facetOptionLabels(groupFacet)).toEqual(['g-missing · 불러오지 못함']);
});

it('screen table: fresh and empty offers nothing with count 0, reads missing ID as not found, and shows no note', async () => {
  const store = createFakeSavedViewStore();
  const dialogEmpty = await openTargetDialogWithGroups(store, null);
  const facetButton = await within(dialogEmpty).findByRole('button', { name: '커스텀 조회 그룹 0개' });
  expect(facetButton).toBeVisible();
  fireEvent.click(facetButton);
  expect(facetOptionLabels(within(dialogEmpty).getByRole('group', { name: '커스텀 조회 그룹' }))).toEqual([]);
  expect(within(dialogEmpty).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialogEmpty).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  cleanup();

  const dialogWithSelected = await openTargetDialogWithGroups(createFakeSavedViewStore(), ['g-missing']);
  const groupFacet = within(dialogWithSelected).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['g-missing · 없는 그룹']));
  expect(within(dialogWithSelected).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialogWithSelected).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
});

it('screen table: reading again failed after an empty list offers nothing, reads missing ID as unavailable, and shows the could-not-load note', async () => {
  const store = createFakeSavedViewStore();
  store.loseSave = true;
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 2) return new Promise((_, reject) => { rejectSecond = reject; });
    return realList(input);
  };

  const dialog = await openTargetDialogWithGroups(store, ['g-missing']);
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['g-missing · 없는 그룹']));
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  fireEvent.click(within(dialog).getAllByRole('button', { name: '모두 지우기' })[0]!);
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Lost group' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  rejectSecond!(new Error('server unreachable'));

  expect(await within(dialog).findByText(MSG_GROUP_LIST_ERROR)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['g-missing · 불러오지 못함']);
});

it('screen table: on list error a retained other-Scope or denied selected ID reads unavailable during error and retry, then restores its specific reason on recovery', async () => {
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E2'] } }),
    testSavedView({ id: 'g-other', kind: 'custom-group', name: 'Other scope group', savedScopeId: 'SYS', target: { fixed: ['E1'] } }),
  ]);
  store.loseSave = true;
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 2) return new Promise((_, reject) => { rejectSecond = reject; });
    const snapshot = [...await realList(input), { id: 'g-denied', denied: true as const, reason: 'forbidden' }];
    if (call === 3) await new Promise<void>(resolve => { releaseThird = resolve; });
    return snapshot;
  };

  const dialog = await openTargetDialogWithGroups(store, ['g-other', 'g-denied']);
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-other · 다른 Scope 그룹', 'g-denied · 볼 권한 없음']));
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();

  fireEvent.click(within(dialog).getAllByRole('button', { name: '모두 지우기' })[0]!);
  fireEvent.click(within(dialog).getByRole('button', { name: /공정 2개/ }));
  fireEvent.click(within(within(dialog).getByRole('button', { name: 'PHOTO만 선택' })).getByText('PHOTO'));
  fireEvent.click(within(dialog).getByRole('button', { name: '그룹으로 저장' }));
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Lost group' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

  expect(await within(dialog).findByRole('alert')).toHaveTextContent(MSG_SAVE_UNKNOWN);
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  rejectSecond!(new Error('server unreachable'));

  expect(await within(dialog).findByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-other · 불러오지 못함', 'g-denied · 불러오지 못함']);

  store.loseSave = false;
  fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: 'Saved while errored' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  expect(await within(dialog).findByText('그룹을 저장했습니다.')).toBeVisible();
  await waitFor(() => expect(releaseThird).not.toBeNull());

  expect(within(dialog).getByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'Saved while errored', 'g-other · 불러오지 못함', 'g-denied · 불러오지 못함']);

  releaseThird!();
  await waitFor(() => expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull());
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group', 'g-other · 다른 Scope 그룹', 'Lost group', 'Saved while errored', 'g-denied · 볼 권한 없음']);
});

it('shows the stale-list note on the picker when a shared menu query fails and keeps it while the next menu query read is held', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  const period = { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' };
  const queryRegistry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('test'), space: spaceId('mars'), label: { ko: '검사', en: 'Test' }, icon: House }],
    menus: [{
      id: 'home', group: groupId('test'), path: '/', primary: true,
      label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
      permission: 'platform:view', requiresScope: true,
      context: { ...noContext, time: 'apply', roomNames: 'apply', condition: 'apply', selection: 'apply' },
      query: { mode: 'apply', required: { context: ['time'] } },
      pageType: 'overview', pageKeys: [], features: { export: false, savedView: false, annotate: false, compare: false },
    }],
  });
  const endpoint = defineEndpoint<null, { hits: number }>({
    id: 'analytics.picker-shared-group-list', menuId: 'home', paramKeys: {}, permission: 'platform:view', requiresScope: true,
    context: { time: 'apply', roomNames: 'apply', condition: 'apply', selection: 'apply' }, kinds: [], mergeTimeDomain: false,
  });
  window.history.replaceState(null, '', `/${buildQuery({ ...baseGlobal, ...period, condition: { customGroup: ['g0'] } })}`);
  const store = createFakeSavedViewStore([
    testSavedView({ id: 'g0', kind: 'custom-group', name: 'Existing group', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  const realList = store.list.bind(store);
  let rejectSecond: ((reason?: unknown) => void) | null = null;
  let releaseThird: (() => void) | null = null;
  let listCall = 0;
  store.list = async input => {
    const call = ++listCall;
    if (call === 2) return new Promise((_, reject) => { rejectSecond = reject; });
    const snapshot = await realList(input);
    if (call === 3) await new Promise<void>(resolve => { releaseThird = resolve; });
    return snapshot;
  };
  const menuQuery = vi.fn(async (_req: MenuQuery): Promise<ApiResponse<{ hits: number }>> => ({
    outcome: 'ok', data: { hits: 1 }, assessments: [], trust: null, correlationId: 'ok',
  }));
  let query!: ReturnType<typeof useMenuQuery>;
  function QueryProbe() { query = useMenuQuery(endpoint, null); return null; }
  const session = testSession(['platform:view']);
  render(
    <I18nProvider>
      <PlatformProvider
        registry={queryRegistry}
        savedViews={store}
        adapter={testAdapter({ session: () => session, menuQuery, listEquipmentFacts: async () => facts })}
      >
        <QueryProbe />
        <TargetPicker
          global={{ ...baseGlobal, ...period, condition: { customGroup: ['g0'] } }}
          cap={{ ...noContext, roomNames: 'apply', condition: 'apply', selection: 'apply' }}
          onChange={vi.fn()}
        />
      </PlatformProvider>
    </I18nProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: /^대상 조건/ }));
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  await within(dialog).findByRole('table');
  const groupFacet = within(dialog).getByRole('group', { name: '커스텀 조회 그룹' });
  await waitFor(() => expect(facetOptionLabels(groupFacet)).toEqual(['Existing group']));
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
  expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull();

  menuQuery.mockClear();
  act(() => query.refetch());
  await waitFor(() => expect(rejectSecond).not.toBeNull());
  await act(async () => { rejectSecond!(new Error('server unreachable')); });

  await waitFor(() => expect(query.response?.outcome).toBe('error'));
  expect(menuQuery).not.toHaveBeenCalled();
  expect(await within(dialog).findByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(within(dialog).queryByText(MSG_GROUP_LIST_ERROR)).toBeNull();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group']);

  act(() => query.refetch());
  await waitFor(() => expect(releaseThird).not.toBeNull());
  expect(within(dialog).getByText(MSG_GROUP_LIST_STALE)).toBeVisible();
  expect(facetOptionLabels(groupFacet)).toEqual(['Existing group']);

  await act(async () => { releaseThird!(); });
  await waitFor(() => expect(within(dialog).queryByText(MSG_GROUP_LIST_STALE)).toBeNull());
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
  expect(query.response?.outcome).toBe('ok');
});
