import { expect, it } from 'vitest';
import { layoutAddress } from '../../../dock/engineModel';
import { panelOrder } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { standaloneWorkspaceKeys } from '../storage';
import { readRawRecord, writeRawBaseRecord } from './seedStorage';
import type { Ctx, WorkspaceState } from '../types';
import { replays, type Replay } from './placementReplay.inputs';

function panelIds(state: WorkspaceState): string[] {
  const { layout } = state;
  return layout.mode === 'fit' ? panelOrder(layout.root) : layout.rows.flatMap(({ node }) => panelOrder(node));
}

function context(ids: string[]): Ctx {
  const primary = { type: 'group' as const, panels: ['trend'], active: 'trend' };
  return { viewport: null, spec: {
    primaryId: 'trend', panelIds: ids, initialPreset: 'base',
    presets: [{ id: 'base', layout: primary }],
  } };
}

function applyStage(state: WorkspaceState, ids: string[]) {
  const ctx = context(ids);
  const wire = new Map<string, string>();
  const storage = {
    getItem: (key: string) => wire.get(key) ?? null,
    setItem: (key: string, value: string) => { wire.set(key, value); },
  };
  const keys = standaloneWorkspaceKeys('impl18-seed');
  writeRawBaseRecord(storage, keys, state);
  const result = applyCommand(state, { type: 'stage' }, ctx);
  expect(readWorkspace(readRawRecord(storage, keys), ctx.spec, ctx)).toEqual({ ...result, arranged: true });
  return result;
}

function replay(input: WorkspaceState, event: Replay['event']): WorkspaceState {
  const ids = panelIds(input);
  const ctx = context(ids);
  switch (event.kind) {
    case 'move':
      return applyCommand(input, { type: 'move', panelId: event.id, target: { panelId: event.target, position: event.position } }, ctx);
    case 'drop': {
      const dropContext = context([...ids, event.id]);
      const floated = applyCommand(input, { type: 'float', panelId: event.id, box: { x: 0, y: 0, width: 400, height: 300 } }, dropContext);
      return applyCommand(floated, { type: 'engineEdit', edit: { kind: 'drop', panels: [event.id], whole: false, target: { root: event.edge } } }, dropContext);
    }
    case 'delete': {
      const hidden = event.wasLive ? applyCommand(input, { type: 'hide', panelId: event.id }, ctx) : input;
      return applyCommand(hidden, { type: 'delete', panelId: event.id }, context(panelIds(hidden)));
    }
    case 'sash':
      return applyCommand(input, { type: 'engineEdit', edit: {
        kind: 'resize', path: layoutAddress(input.layout, event.path, 'drawing')!, index: event.index, px: event.px,
        limits: event.px.map(() => ({ minimum: 0, maximum: Infinity })),
      } }, ctx);
    case 'stage':
      return applyStage(input, event.shown);
  }
}

const records = (state: WorkspaceState) => state.memory?.departures?.map(({ panelId }) => panelId) ?? [];

it.each(replays)('IMPL11 seed $seed step $step $behavior', ({ input, event, records: expected, expectedLayout, next }) => {
  const result = replay(input, event);
  expect(records(result)).toEqual(expected);
  if (expectedLayout) expect(result.layout).toEqual(expectedLayout);
  if (next) expect(records(applyStage(result, next.shown))).toEqual(next.records);
});
