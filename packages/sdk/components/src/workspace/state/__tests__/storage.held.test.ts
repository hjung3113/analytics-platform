import { expect, it, vi } from 'vitest';
import { LIMIT } from '../../../dock/engine/rowLimit';
import { layoutForDisplay, layoutRows } from '../rows';
import { serializePreference, standaloneWorkspaceKeys, type PanelWorkspaceStorage } from '../storage';
import { holdWorkspace, readWorkspaceRecord } from '../store';
import type { WorkspaceState } from '../types';
import { initializedWorkspace } from '../read';
import { stageOnHandle, testEnv, testView, writeThroughStore } from './storeTestHelper';

const keys = standaloneWorkspaceKeys('held-layout');
const state: WorkspaceState = {
  version: 2, preset: 'main', layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } },
};
const refusing: PanelWorkspaceStorage = {
  getItem: () => null,
  setItem() { throw new Error('quota'); },
};

it('retains a refused write when a second workspace acquires the same key', () => {
  const first = holdWorkspace(keys, refusing, () => {});
  try {
    writeThroughStore(keys, state, null, refusing);
    const second = holdWorkspace({ ...keys }, refusing, () => {});
    try {
      expect(readWorkspaceRecord(keys, refusing, null).input).toEqual(state);
    } finally {
      second.release();
    }
  } finally {
    first.release();
  }
});

it('registers the first holder and forgets its refused write on final release', () => {
  const first = holdWorkspace(keys, refusing, () => {});
  try {
    writeThroughStore(keys, state, null, refusing);
    expect(readWorkspaceRecord(keys, refusing, null).input).toEqual(state);
  } finally {
    first.release();
  }
  expect(readWorkspaceRecord(keys, refusing, null).input).toBeNull();
});

it('does not promote an equal retry while another refused scope is newer', () => {
  let disk: string | null = null;
  let refuses = true;
  const storage: PanelWorkspaceStorage = {
    getItem: () => disk,
    setItem(_key, value) {
      if (refuses) throw new Error('quota');
      disk = value;
    },
  };
  const holder = holdWorkspace(keys, storage, () => {});
  const write = (scope: string) => writeThroughStore(keys, state, scope, storage);
  try {
    write('A');
    write('B');
    write('A');
    refuses = false;
    write('C');
    const saved: [string, string][] = JSON.parse(disk ?? '[]');
    expect(saved.map(([scope]) => scope)).toEqual(['C', 'B', 'A']);
  } finally {
    holder.release();
  }
});

it('retains the eighth refused scope and drops the oldest on the ninth', () => {
  const holder = holdWorkspace(keys, refusing, () => {});
  const write = (scope: string) => writeThroughStore(keys, state, scope, refusing);
  try {
    for (const scope of 'ABCDEFGH') write(scope);
    expect(readWorkspaceRecord(keys, refusing, 'A').input).toEqual(state);

    // Writing the ninth scope evicts 'A' (oldest) from refusedScopes while keeping 'B'..'I'.
    // With empty disk and refused setItem, the last Map.set on a non-empty refusedScopes map holds ['B'..'I'].
    const sets = vi.spyOn(Map.prototype, 'set');
    try {
      write('I');
      const refusedMap = [...sets.mock.contexts].reverse().find(
        (ctx): ctx is Map<string, string> => ctx instanceof Map && ctx.size === 8 && ctx.has('I') && !ctx.has('A') && [...ctx.keys()][0] === 'B',
      );
      expect(refusedMap ? [...refusedMap.keys()] : []).toEqual([...'BCDEFGHI']);
    } finally {
      sets.mockRestore();
    }
  } finally {
    holder.release();
  }
});

it('uses the versioned standalone key for physical reads and writes', () => {
  const getItem = vi.fn(() => null);
  const setItem = vi.fn();
  const storage = { getItem, setItem };
  const standaloneKeys = standaloneWorkspaceKeys('saved-layout');
  writeThroughStore(standaloneKeys, state, null, storage);
  expect(getItem).toHaveBeenCalledWith('saved-layout:v2');
  expect(setItem).toHaveBeenCalledWith('saved-layout:v2', JSON.stringify(state));
});

it('tolerates denial of access to the browser storage object itself', () => {
  const getter = vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
    throw new Error('denied');
  });
  try {
    const holder = holdWorkspace(keys, undefined, () => {});
    expect(readWorkspaceRecord(keys, undefined, null).input).toBeNull();
    stageOnHandle(holder, keys, state, 'A');
    expect(readWorkspaceRecord(keys, undefined, 'A').input).toEqual(state);
    expect(() => holder.release()).not.toThrow();
  } finally {
    getter.mockRestore();
  }
});

it.each([{ type: 'reset' }, { type: 'preset', id: 'base' }] as const)('writes nothing, marks no edit and keeps the view for a $type that changes nothing while no row height is limited (#3580)', command => {
  vi.useFakeTimers();
  const setItem = vi.fn();
  const onView = vi.fn();
  const handle = holdWorkspace(keys, { getItem: () => null, setItem }, onView);
  try {
    const env = testEnv(keys);
    const opened = initializedWorkspace({ spec: env.spec, viewport: null });
    handle.present(testView(opened, null, null), env);
    const before = handle.newest();
    handle.dispatch([command], () => null);
    vi.runAllTimers();
    expect(handle.newest()).toBe(before);
    expect(before?.edit).toBeNull();
    expect(onView).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();

    // The same handle does announce and write a command that changes something.
    handle.dispatch([{ type: 'activate', panelId: 'b' }], () => null);
    vi.runAllTimers();
    expect(onView).toHaveBeenCalledOnce();
    expect(setItem).toHaveBeenCalledOnce();
  } finally {
    handle.release();
    vi.useRealTimers();
  }
});

it.each([
  { command: { type: 'reset' }, held: 'stored' },
  { command: { type: 'preset', id: 'base' }, held: 'stored' },
  { command: { type: 'reset' }, held: 'in memory' },
  { command: { type: 'preset', id: 'base' }, held: 'in memory' },
] as const)('shows a $command.type that only gives the rows other limits without a write or an edit ($held)', ({ command, held }) => {
  vi.useFakeTimers();
  const setItem = vi.fn();
  const onView = vi.fn();
  const paneKeys = held === 'stored' ? keys : null;
  const handle = holdWorkspace(paneKeys, { getItem: () => null, setItem }, onView);
  try {
    const env = testEnv(paneKeys);
    const spec = { ...env.spec, initialMode: 'stack' as const, rowPreferred: () => 600, preferredHeights: new Map(env.spec.panelIds.map(id => [id, 600])) };
    const viewport = { visible: 900, fitBaseline: 860, oneRow: 300 };
    const opened = initializedWorkspace({ spec, viewport });
    // The preferences gave the rows 600, drawn up to 400 since an opening there. The command comes at 900, so it gives the rows no limit.
    const limited: WorkspaceState = { ...opened, layout: { mode: 'stack', rows: layoutRows(opened.layout).map(row => ({ ...row, [LIMIT]: 400 })) } };
    const drawn = (state: WorkspaceState | undefined) => state && layoutRows(layoutForDisplay(state, { spec, viewport }, 900)).map(({ px }) => px);
    expect(drawn(limited)).toEqual(layoutRows(opened.layout).map(() => 400));
    handle.present(testView(limited, null, null), { ...env, spec });
    handle.dispatch([command], () => viewport);
    vi.runAllTimers();
    expect(onView).toHaveBeenCalledOnce();
    expect(handle.newest()?.edit).toBeNull();
    expect(handle.newest()?.state).toStrictEqual(opened);
    expect(drawn(handle.newest()?.state)).toEqual(layoutRows(opened.layout).map(() => 600));
    expect(serializePreference(limited)).toBe(serializePreference(opened));
    expect(setItem).not.toHaveBeenCalled();
  } finally {
    handle.release();
    vi.useRealTimers();
  }
});
