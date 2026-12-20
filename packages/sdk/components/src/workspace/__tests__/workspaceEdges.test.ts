// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../state/commands';
import { readWorkspace } from '../state/read';
import { storedPercent } from '../../../../../../tooling/test-support/storedPercent'; // O-1 owner decision
import { clampFloatingPanel } from '../../dock/schema';
import { drawDock } from '../../dock/layoutGeometry';
import { drawnBounds } from '../../dock/__tests__/drawnBounds';
import { floatingGestureMinimum } from '../../dock/useDockFloat';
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
  it('drops unknown and primary floating ids, validates numbers, writes version 2', () => {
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
    expect(observe(state).floating).toEqual([box]);
    expect(observe(state).collapsed).toEqual({ side: 'left' });
    expect(clampFloatingPanel(box, { width: 800, height: 600 })).toEqual({ ...box, x: 240, y: 0 });
  });
  it('round-trips the stored dock tree and positions a float outside it', () => {
    const moved = applyCommand(readWorkspace(null, spec, ctx), { type: 'float', panelId: box.panelId, box }, ctx);
    const state = observe(moved);
    const restored = readWorkspace(JSON.parse(JSON.stringify(moved)), spec, ctx);
    expect(observe(restored).layout).toEqual(state.layout);
    const drawing = drawDock({ mode: 'fit', root: decodeV1Tree(state.layout)! }, new Map(), { width: 100, height: 80 }, null, state.floating ?? []);
    expect(drawing.groups.filter(group => !group.float).flatMap(({ group }) => group.panels)).toEqual(['main', 'other']);
    const floats = drawing.groups.filter(group => group.float);
    expect(floats).toHaveLength(1);
    const floating = floats[0]!;
    const frame = document.createElement('div');
    for (const [key, value] of Object.entries(floating.box)) frame.style.setProperty(`--dock-group-${key}`, String(value));
    expect({ panelId: floating.group.active, ...drawnBounds(frame, 800, 600) }).toEqual({ ...box, x: 240, y: 0 });
  });
  it('caps a floated panel minimum to its clamped box, keeping oversized content scrollable', () => {
    const displayed = clampFloatingPanel(box, { width: 800, height: 600 });
    expect(floatingGestureMinimum(displayed, { minWidth: 900, minHeight: 800 }, { width: 100, height: 80 }))
      .toEqual({ width: 560, height: 440 });
  });
});
