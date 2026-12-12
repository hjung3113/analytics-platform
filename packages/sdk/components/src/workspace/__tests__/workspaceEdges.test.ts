import { describe, expect, it } from 'vitest';
import { applyCommand } from '../state/commands';
import { readWorkspace } from '../state/read';
import { storedPercent } from '../../../../../../tooling/test-support/storedPercent'; // O-1 owner decision
import { clampFloatingPanel } from '../../dock/schema';
import { readEngineStructure, toEngineLayout } from '../../dock/engineModel';
import { decodeV1Tree } from '../../dock/percent';
import { workspacePreferenceRecord } from './workspacePreferenceSeed';

const preset = { id: 'all', layout: { type: 'group' as const, panels: ['main', 'side', 'other'] } };
const spec = { panelIds: ['main', 'side', 'other'], primaryId: 'main', presets: [preset], initialPreset: 'all', initialMode: 'fit' as const };
const ctx = { spec, viewport: null };
const layout = { type: 'group', panels: spec.panelIds, active: 'main' };
const legacy = { v: 1, preset: 'all', layout, hidden: [] };
const observe = (state: ReturnType<typeof readWorkspace>) =>
  storedPercent({ getItem: () => JSON.stringify(state) }, 'workspace:v2')!; // O-1 owner decision
const box = { panelId: 'side', x: 5000, y: -20, width: 560, height: 440 };

describe('workspace edge preference (#2435)', () => {
  it('starts with nothing collapsed and reads an old v1 unchanged', () => {
    const state = readWorkspace(null, spec, ctx);
    expect(observe(state).hidden).toEqual([]);
    expect(readWorkspace(legacy, spec, ctx)).toEqual(state);
  });
  it.each(['left', 'top'] as const)('remembers %s for a hidden panel and through pinning', edge => {
    const state = applyCommand(readWorkspace(null, spec, ctx), { type: 'collapse', panelId: 'side', edge }, ctx);
    expect(observe(state).hidden).toEqual(['side']);
    expect(observe(state).collapsed).toEqual({ side: edge });
    expect(readWorkspace(JSON.parse(JSON.stringify(state)), spec, ctx)).toEqual(state);
    expect(observe(applyCommand(state, { type: 'pinOpen', panelId: 'side' }, ctx)).collapsed).toEqual({ side: edge });
    expect(applyCommand(state, { type: 'collapse', panelId: 'main', edge }, ctx)).toBe(state);
  });
  it('keeps absent floating intents in v2, drops the primary intent and validates numbers', () => {
    const { panelId: _panelId, ...geometry } = box;
    const savedSpec = { ...spec, primaryId: 'former-primary', panelIds: [...spec.panelIds, 'ghost', 'former-primary'] };
    const saved = workspacePreferenceRecord(savedSpec, { commands: [
      { type: 'collapse', panelId: 'side', edge: 'left' },
      { type: 'collapse', panelId: 'ghost', edge: 'top' },
      { type: 'collapse', panelId: 'main', edge: 'left' },
      { type: 'float', panelId: 'side', box: geometry },
      { type: 'float', panelId: 'ghost', box: geometry },
      { type: 'float', panelId: 'main', box: geometry },
      { type: 'float', panelId: 'other', box: { ...geometry, width: NaN } },
    ] });
    const state = readWorkspace(saved, spec, ctx);
    expect(state.version).toBe(2); // O-1 owner decision
    expect(observe(state).floating).toEqual([box, { panelId: 'ghost', ...geometry }]);
    expect(observe(state).collapsed).toEqual({ side: 'left', ghost: 'top' });
    expect(clampFloatingPanel(box, { width: 800, height: 600 })).toEqual({ ...box, x: 240, y: 0 });
  });
  it('floating round-trips the engine model without joining the grid', () => {
    const state = observe(applyCommand(readWorkspace(null, spec, ctx), { type: 'float', panelId: box.panelId, box }, ctx));
    const engine = toEngineLayout({ mode: 'fit', root: decodeV1Tree(state.layout)! }, spec.panelIds.map(id => ({ id, title: id })), { width: 100, height: 80 }, { width: 800, height: 600 }, state.floating);
    expect(readEngineStructure(engine.grid, decodeV1Tree(state.layout)!)).toEqual(state.layout);
    const floating = engine.floatingGroups?.map(({ data, position }) => ({
      panelId: data.views[0], x: position.left, y: position.top, width: position.width, height: position.height,
    }));
    expect(floating).toEqual([{ ...box, x: 240, y: 0 }]);
  });
  it('caps a floated panel minimum to its clamped box, keeping oversized content scrollable', () => {
    const engine = toEngineLayout({ mode: 'fit', root: { type: 'group', panels: ['main'], active: 'main' } }, [{ id: 'main', title: 'Main' }, { id: 'side', title: 'Side', minWidth: 900, minHeight: 800 }], { width: 100, height: 80 }, { width: 800, height: 600 }, [box]);
    expect(engine.panels.side).toMatchObject({ minimumWidth: 560, minimumHeight: 440 });
  });
});
