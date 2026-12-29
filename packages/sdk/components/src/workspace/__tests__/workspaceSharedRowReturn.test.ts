import { memoryStorage } from '@ap/kernel/testing';
import { expect, it } from 'vitest';
import { applyCommand } from '../state/commands';
import { readWorkspace } from '../state/read';
import { standaloneWorkspaceKeys } from '../state/storage';
import { readRawRecord, writeRawBaseRecord } from '../state/__tests__/seedStorage';
import type { Command, Ctx } from '../state/types';

const ctx: Ctx = {
  spec: {
    panelIds: ['matrix', 'settings'],
    primaryId: 'matrix',
    initialMode: 'fit',
    initialPreset: 'matrix',
    presets: [{ id: 'matrix', layout: { type: 'group', panels: ['matrix'] } }],
    sharedRows: [{ id: 'trends', panels: ['settings'] }],
  },
  viewport: null,
};

const bottomDrop: Command = {
  type: 'engineEdit',
  edit: {
    kind: 'drop', panels: ['settings'], whole: true,
    target: { panelId: 'matrix', position: 'bottom' },
  },
};

const tabDrop: Command = {
  type: 'engineEdit',
  edit: {
    kind: 'drop', panels: ['settings'], whole: true,
    target: { panelId: 'matrix', position: 'center' },
  },
};

it.each([
  { placement: 'bottom drop', commands: [bottomDrop], reload: false },
  { placement: 'bottom drop', commands: [bottomDrop], reload: true },
  { placement: 'tab then move below', commands: [tabDrop, { type: 'moveBelow', panelId: 'settings' }], reload: false },
  { placement: 'tab then move below', commands: [tabDrop, { type: 'moveBelow', panelId: 'settings' }], reload: true },
] satisfies { placement: string; commands: Command[]; reload: boolean }[])(
  'restores the declared 63/37 row after $placement (reload=$reload)',
  ({ commands, reload }) => {
    const initial = readWorkspace(null, ctx.spec, ctx);
    const moved = commands.reduce((state, command) => applyCommand(state, command, ctx), initial);
    const resized = applyCommand(moved, {
      type: 'engineEdit',
      edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 130000, minimums: [0, 0] },
    }, ctx);
    const expected = {
      mode: 'fit',
      root: {
        type: 'branch', dir: 'column',
        children: [{ type: 'group', panels: ['matrix'] }, { type: 'group', panels: ['settings'] }],
      },
    };
    expect(resized.layout).toMatchObject(expected);
    const hidden = applyCommand(resized, { type: 'hide', panelId: 'settings' }, ctx);
    const storage = memoryStorage();
    const keys = standaloneWorkspaceKeys('shared-row-return');
    if (reload) writeRawBaseRecord(storage, keys, hidden);
    const beforeShow = reload ? readWorkspace(readRawRecord(storage, keys), ctx.spec, ctx) : hidden;
    const reopened = applyCommand(beforeShow, { type: 'show', panelId: 'settings' }, ctx);
    expect(reopened.layout).toMatchObject(expected);
    if (reopened.layout.mode !== 'fit' || reopened.layout.root.type !== 'branch') throw new Error('Expected two fitted rows');
    const [matrix, settings] = reopened.layout.root.sizes as [number, number];
    expect(matrix * 37).toBe(settings * 63);
  },
);
