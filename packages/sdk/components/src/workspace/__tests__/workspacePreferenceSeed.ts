import { applyCommand } from '../state/commands';
import { initializedWorkspace } from '../state/read';
import { standaloneWorkspaceKeys, workspaceStorageKeys, type PanelWorkspaceStorage } from '../state/storage';
import { writeRawBaseRecord, writeRawScopeIndex } from '../state/__tests__/seedStorage';
import type { Command, PanelWorkspaceLayout, WorkspaceSpec, WorkspaceState } from '../state/types';

type PreferenceSeed = {
  preset?: string;
  mode?: WorkspaceState['layout']['mode'];
  layout?: PanelWorkspaceLayout;
  rows?: readonly (number | 'auto')[];
  commands?: readonly Command[];
};

type Destination = {
  key: string;
  platform?: { user: string; menu: string };
  scope?: string;
  storage: PanelWorkspaceStorage;
};

/** Start with the declarations at save time and run the same edits as the app. */
export function seedWorkspacePreference(spec: WorkspaceSpec, seed: PreferenceSeed, destination: Destination): void {
  const presetId = seed.preset ?? spec.initialPreset;
  const declared = seed.layout
    ? { ...spec, presets: [{ id: presetId, layout: seed.layout }, ...spec.presets.filter(preset => preset.id !== presetId)] }
    : spec;
  const ctx = { spec: declared, viewport: null };
  let state = initializedWorkspace(ctx, { mode: seed.mode, presetId });
  // When `seed.layout` overrides the preset, the stored record represents an arranged layout rather than the caller's default.
  if (seed.layout) {
    const { arranged: _arranged, ...rest } = state;
    state = rest;
  }
  for (const command of seed.commands ?? []) state = applyCommand(state, command, ctx);
  seed.rows?.forEach((px, index) => {
    if (px !== 'auto') state = applyCommand(state, { type: 'resizeRow', index, px }, ctx);
  });
  const { key, platform, scope, storage } = destination;
  const keys = platform ? workspaceStorageKeys(platform.user, platform.menu, key) : standaloneWorkspaceKeys(key);
  if (scope === undefined) {
    writeRawBaseRecord(storage, keys, state);
    return;
  }
  const existing = storage.getItem(`${keys.current}:scopes`);
  const entries: [string, string][] = existing ? JSON.parse(existing) as [string, string][] : [];
  if (entries.some(([id]) => id === scope)) {
    throw new Error(`seedWorkspacePreference does not reimplement scope promotion for duplicate scope "${scope}"`);
  }
  writeRawScopeIndex(storage, keys, [[scope, state], ...entries]);
}

/** Give reader tests the exact record written at save time, before any restore can repair it. */
export function workspacePreferenceRecord(spec: WorkspaceSpec, seed: PreferenceSeed): unknown {
  const values = new Map<string, string>();
  const storage: PanelWorkspaceStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
  const key = 'workspace';
  seedWorkspacePreference(spec, seed, { storage, key });
  const stored = storage.getItem(standaloneWorkspaceKeys(key).current);
  if (stored === null) throw new Error('Expected a saved workspace preference');
  return JSON.parse(stored) as unknown;
}
