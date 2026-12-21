import { expect, it } from 'vitest';
import fixtures from '../../../dock/engine/__tests__/main-dockview.fixtures.json';
import type { FreeNode } from '../../../dock/engine/tree';
import { readDockShare } from '../../../dock/schema';
import seeds from './dockview-v2.seeds.json';
import { readWorkspace } from '../read';
import type { WorkspaceSpec } from '../types';

type Arrangement =
  | { panels: readonly string[]; active: string }
  | { dir: string; children: Arrangement[] };

function arrangement(node: FreeNode): Arrangement {
  return node.type === 'group'
    ? { panels: node.panels, active: node.active }
    : { dir: node.dir, children: node.children.map(arrangement) };
}

// D3 preserves measured heights on surviving rows.
const rowLineagePx: Readonly<Record<string, readonly (number | undefined)[]>> = {
  W03: [720, 360, 360],
  W05: [540, 270, 270],
  W08: [540, 270, 270],
};

const changedReads = fixtures.workspace.flatMap(({ reads, spec }, index) =>
  // W10 and W12 describe replacements performed only by the old v1 reader.
  reads.filter(({ read }) => read !== 'the same panels' && index !== 9 && index !== 11).map((read) => {
    const id = `W${String(index + 1).padStart(2, '0')}`;
    const decision = rowLineagePx[id] ? ' (D3 row lineage)' : '';
    return { name: `${id} ${read.read}${decision}`, id, read, spec, stored: seeds[index] };
  }));

it.each(changedReads)('$name', ({ id, read, spec, stored }) => {
  const panelSplits = Object.fromEntries(Object.entries(spec.panelSplits ?? {}).map(([panelId, split]) =>
    [panelId, 'before' in split
      ? { before: split.before, share: readDockShare(split.share)! }
      : { below: readDockShare(split.below)! }]));
  const declared = {
    ...spec, panelIds: read.panelIds, presets: fixtures.presets, panelSplits,
  } as WorkspaceSpec;
  const state = readWorkspace(stored, declared, { spec: declared, viewport: null });
  const { expected } = read;
  const mode = 'mode' in expected && expected.mode === 'stack' ? 'stack' : 'fit';
  const main = arrangement(expected.layout as FreeNode);
  const mainRows = 'children' in main && main.dir === 'column' ? main.children : [main];
  const hidden = Object.entries(state.panels ?? {}).filter(([, intent]) => intent.place.at !== 'free').map(([panelId]) => panelId);

  expect({ preset: state.preset, mode: state.layout.mode, hidden }).toEqual({
    preset: expected.preset, mode, hidden: expected.hidden,
  });
  if (state.layout.mode === 'fit') {
    expect(arrangement(state.layout.root)).toEqual(main);
  } else {
    expect(state.layout.rows.map(({ node }) => arrangement(node))).toEqual(mainRows);
    const rows = rowLineagePx[id] ?? ('rows' in expected ? expected.rows : undefined);
    if (rows) expect(state.layout.rows.map(({ px }) => px)).toEqual(rows);
  }
});
