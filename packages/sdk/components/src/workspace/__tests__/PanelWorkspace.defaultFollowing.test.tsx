import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { activeTabs, groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(cleanup);

const KEY = 'test:default-following';
const title = (value: string) => ({ ko: value, en: value });
const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: PanelWorkspaceLayout[]): PanelWorkspaceLayout =>
  ({ type: 'branch', dir, sizes, children });
const panel = (id: string, name: string) => ({ id, title: title(name), render: () => <div>{name} body</div> });

const tree = panel('tree', 'Tree');
const source = { ...panel('source', 'Source'), primary: true };
const average = panel('average', 'Average');
const trend = panel('trend', 'Trend');
const raw = panel('raw', 'Raw');
const distribution = panel('distribution', 'Distribution');
const equipment = panel('equipment', 'Equipment');

const STACK_BASE = branch('column', [1, 1, 1], branch('row', [1, 1], group('source'), group('average')), group('trend'), group('tree'));
const STACK_RAW = branch('column', [1, 1, 1, 1], branch('row', [1, 1], group('source'), group('average')), group('trend'), group('tree'), group('raw'));
const FIT_Q2A = branch('row', [25, 75], group('tree'), branch('column', [45, 55], branch('row', [50, 50], group('source'), group('average')), group('trend')));
const FIT_Q3B = branch('row', [25, 75], branch('column', [50, 50], group('tree'), branch('row', [50, 50], group('source'), group('average'))), branch('column', [60, 40], group('trend'), group('raw')));

function setup() {
  const storage = memoryStorage();
  const flush = () => {
    fireEvent(window, new Event('pagehide'));
    const saved = storage.getItem(`${KEY}:v2`);
    return saved === null ? null : JSON.parse(saved) as WorkspaceState;
  };
  const renderWorkspace = (withRaw: boolean, props: Partial<PanelWorkspaceProps> = {}) => (
    <I18nProvider>
      <PanelWorkspace
        label={title('Workspace')}
        persistKey="hw-default"
        persistence={{ key: KEY, storage }}
        panels={withRaw ? [tree, source, average, trend, raw] : [tree, source, average, trend]}
        presets={[
          { id: 'fit-step', label: title('Fit'), layout: withRaw ? FIT_Q3B : FIT_Q2A },
          { id: 'stack-step', label: title('Stack'), layout: withRaw ? STACK_RAW : STACK_BASE },
        ]}
        initialPreset="fit-step"
        stackPreset="stack-step"
        initialMode="stack"
        defaultLayoutRevision={withRaw ? 'linked:raw' : 'linked:base'}
        compactBelow={0}
        {...props}
      />
    </I18nProvider>
  );
  return { storage, flush, renderWorkspace };
}

async function switchMode(mode: 'fit' | 'stack') {
  const name = mode === 'fit' ? '화면 맞춤' : '아래로 쌓기';
  await userEvent.click(await screen.findByRole('button', { name: '높이 방식' }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name }));
}

function fitMode() {
  return document.querySelector('[data-workspace-mode]')?.getAttribute('data-workspace-mode');
}

function savedTreeSizes(saved: WorkspaceState | null) {
  if (!saved || saved.layout.mode !== 'fit' || saved.layout.root.type !== 'branch') return null;
  return saved.layout.root.sizes;
}

describe('PanelWorkspace: default-following vs arranged (#4443)', () => {
  it('follows the declared Fit preset (Q2 A -> Q3 B -> Q2 A) when raw opens and closes after switching to Fit, including across reload', async () => {
    const { storage, flush, renderWorkspace } = setup();
    const view = render(renderWorkspace(false));
    await screen.findByRole('tab', { name: 'Source' });
    expect(fitMode()).toBe('stack');

    await switchMode('fit');
    await waitFor(() => expect(fitMode()).toBe('fit'));
    await waitFor(() => expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['average'], ['trend']]));
    const savedFit = flush();
    expect(savedFit?.layout.mode).toBe('fit');
    expect(savedFit?.arranged).toBe(false);

    // Open raw in the same session: Q2 A becomes Q3 B while staying in Fit.
    view.rerender(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(fitMode()).toBe('fit');
    await waitFor(() => expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['average'], ['trend'], ['raw']]));
    expect(flush()?.layout.mode).toBe('fit');
    expect(flush()?.layout).toMatchObject({
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        children: [
          { type: 'branch', dir: 'column', children: [{ type: 'group', panels: ['tree'] }, { type: 'branch', dir: 'row' }] },
          { type: 'branch', dir: 'column', children: [{ type: 'group', panels: ['trend'] }, { type: 'group', panels: ['raw'] }] },
        ],
      },
    });

    // Reload with raw still open: still Fit Q3 B, still default-following.
    flush();
    view.unmount();
    const reloaded = render(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(fitMode()).toBe('fit');
    expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['average'], ['trend'], ['raw']]);
    expect(reloaded.container.querySelector('[data-workspace-mode]')).toHaveAttribute('data-workspace-mode', 'fit');

    // Close raw: back to Fit Q2 A on screen while staying in Fit, without rewriting the default-following record.
    reloaded.rerender(renderWorkspace(false));
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Raw' })).toBeNull());
    expect(fitMode()).toBe('fit');
    expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['average'], ['trend']]);
    expect(flush()?.arranged).toBe(false);
    // Switching back to Stack proves the reloaded state still follows the declared default.
    await switchMode('stack');
    await waitFor(() => expect(fitMode()).toBe('stack'));
    expect(flush()?.preset).toBe('stack-step');
    expect(flush()?.arranged).toBe(false);
    // Reloading a stale Q2 A record with `arranged: false` directly into raw-open renders Q3 B immediately on first paint.
    storage.setItem(`${KEY}:v2`, JSON.stringify(savedFit));
    reloaded.unmount();
    const staleReloaded = render(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(fitMode()).toBe('fit');
    expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['average'], ['trend'], ['raw']]);
    const walkDom = (node: Element): unknown => {
      if (node.hasAttribute('data-dock-group')) {
        return [...node.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(t => t.dataset.tabPanelId);
      }
      return [...node.children]
        .filter(c => c.hasAttribute('data-dock-split') || c.hasAttribute('data-dock-group'))
        .map(walkDom);
    };
    const renderer = staleReloaded.container.querySelector('[data-panel-workspace-renderer]');
    const rootNode = renderer && [...renderer.children].find(c => c.hasAttribute('data-dock-split') || c.hasAttribute('data-dock-group'));
    expect(rootNode ? walkDom(rootNode) : null).toEqual([
      [['tree'], [['source'], ['average']]],
      [['trend'], ['raw']],
    ]);
    staleReloaded.unmount();
  });

  it('keeps an arranged layout and its resized split when raw arrives and when switching height modes (C4)', async () => {
    const { storage, flush, renderWorkspace } = setup();
    // Old v2 Fit record matching Q2 A structure, except resized split ratios (40/60 instead of 25/75).
    const resizedOldRecord: WorkspaceState = {
      version: 2,
      preset: 'fit-step',
      layout: {
        mode: 'fit',
        root: {
          type: 'branch',
          dir: 'row',
          sizes: [400_000, 600_000],
          children: [
            { type: 'group', panels: ['tree'], active: 'tree' },
            {
              type: 'branch',
              dir: 'column',
              sizes: [450_000, 550_000],
              children: [
                {
                  type: 'branch',
                  dir: 'row',
                  sizes: [700_000, 300_000],
                  children: [
                    { type: 'group', panels: ['source'], active: 'source' },
                    { type: 'group', panels: ['average'], active: 'average' },
                  ],
                },
                { type: 'group', panels: ['trend'], active: 'trend' },
              ],
            },
          ],
        },
      },
    };
    storage.setItem(`${KEY}:v2`, JSON.stringify(resizedOldRecord));

    const view = render(renderWorkspace(false));
    await screen.findByRole('tab', { name: 'Source' });
    expect(fitMode()).toBe('fit');

    // Mode switch Fit -> Stack must NOT replace the resized layout with stackPreset.
    await switchMode('stack');
    await waitFor(() => expect(fitMode()).toBe('stack'));
    const stacked = flush();
    expect(stacked?.arranged).not.toBe(false);
    expect(stacked?.layout.mode).toBe('stack');
    if (stacked?.layout.mode === 'stack') {
      expect(stacked.layout.rows).toHaveLength(1);
      expect(stacked.layout.rows[0]?.node).toMatchObject({ type: 'branch', dir: 'row', sizes: [400_000, 600_000] });
    }

    // Switching back Stack -> Fit keeps the resized split intact.
    await switchMode('fit');
    await waitFor(() => expect(fitMode()).toBe('fit'));
    expect(savedTreeSizes(flush())).toEqual([400_000, 600_000]);

    // Opening raw reconciles instead of replacing with Q3 B.
    view.rerender(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(savedTreeSizes(flush())).toEqual([400_000, 600_000]);
  });

  it('treats reordered tabs in an old v2 record as arranged across a mode switch (C4)', async () => {
    const { storage, flush } = setup();
    const fitTabs = branch('row', [30, 70], group('tree', 'average'), group('source', 'trend'));
    const stackRows = branch('column', [1, 1], group('tree', 'average'), group('source', 'trend'));
    const oldReordered: WorkspaceState = {
      version: 2,
      preset: 'fit-step',
      layout: {
        mode: 'fit',
        root: {
          type: 'branch',
          dir: 'row',
          sizes: [300_000, 700_000],
          children: [
            { type: 'group', panels: ['average', 'tree'], active: 'average' },
            { type: 'group', panels: ['source', 'trend'], active: 'source' },
          ],
        },
      },
    };
    storage.setItem(`${KEY}:v2`, JSON.stringify(oldReordered));
    render(
      <I18nProvider>
        <PanelWorkspace
          label={title('Workspace')}
          persistKey="hw-tabs"
          persistence={{ key: KEY, storage }}
          panels={[tree, source, average, trend]}
          presets={[
            { id: 'fit-step', label: title('Fit'), layout: fitTabs },
            { id: 'stack-step', label: title('Stack'), layout: stackRows },
          ]}
          initialPreset="fit-step"
          stackPreset="stack-step"
          initialMode="fit"
          compactBelow={0}
        />
      </I18nProvider>,
    );
    await screen.findByRole('tab', { name: 'Average' });
    await switchMode('stack');
    await waitFor(() => expect(fitMode()).toBe('stack'));
    expect(groupsOnScreen()).toEqual([['average', 'tree'], ['source', 'trend']]);
    expect(flush()?.arranged).not.toBe(false);
  });

  it('treats an unmarked old v2 Fit record matching the declared preset as arranged (no legacy inference)', async () => {
    const { storage, flush, renderWorkspace } = setup();
    const oldDefault: WorkspaceState = {
      version: 2,
      preset: 'fit-step',
      layout: {
        mode: 'fit',
        root: {
          type: 'branch',
          dir: 'row',
          sizes: [250_000, 750_000],
          children: [
            { type: 'group', panels: ['tree'], active: 'tree' },
            {
              type: 'branch',
              dir: 'column',
              sizes: [450_000, 550_000],
              children: [
                {
                  type: 'branch',
                  dir: 'row',
                  sizes: [500_000, 500_000],
                  children: [
                    { type: 'group', panels: ['source'], active: 'source' },
                    { type: 'group', panels: ['average'], active: 'average' },
                  ],
                },
                { type: 'group', panels: ['trend'], active: 'trend' },
              ],
            },
          ],
        },
      },
    };
    storage.setItem(`${KEY}:v2`, JSON.stringify(oldDefault));

    const view = render(renderWorkspace(false));
    await screen.findByRole('tab', { name: 'Source' });
    expect(fitMode()).toBe('fit');

    // Without a written `arranged` marker, raw joins in place instead of rebuilding to Q3 B.
    view.rerender(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(fitMode()).toBe('fit');
    expect(savedTreeSizes(flush())).toEqual([250_000, 750_000]);
    // The rendered arrangement keeps the stored split and nested branches; Raw joins Source's group, Source stays active.
    expect(groupsOnScreen()).toEqual([['tree'], ['source', 'raw'], ['average'], ['trend']]);
    expect(activeTabs()).toEqual(['tree', 'source', 'average', 'trend']);

    // Switching to Stack converts the stored arrangement instead of replacing it with stackPreset.
    await switchMode('stack');
    await waitFor(() => expect(fitMode()).toBe('stack'));
    expect(groupsOnScreen()).toEqual([['tree'], ['source', 'raw'], ['average'], ['trend']]);
    expect(activeTabs()).toEqual(['tree', 'source', 'average', 'trend']);
    const stacked = flush();
    expect(stacked?.preset).toBe('fit-step');
    expect(stacked?.arranged).toBe(true);
    // One Stack row carries the converted tree: 250/750 split, 450/550 column, 50/50 row, Raw in Source's group.
    expect(stacked?.layout).toEqual({
      mode: 'stack',
      rows: [{
        node: {
          type: 'branch',
          dir: 'row',
          sizes: [250_000, 750_000],
          children: [
            { type: 'group', panels: ['tree'], active: 'tree' },
            {
              type: 'branch',
              dir: 'column',
              sizes: [450_000, 550_000],
              children: [
                {
                  type: 'branch',
                  dir: 'row',
                  sizes: [500_000, 500_000],
                  children: [
                    { type: 'group', panels: ['source', 'raw'], active: 'source' },
                    { type: 'group', panels: ['average'], active: 'average' },
                  ],
                },
                { type: 'group', panels: ['trend'], active: 'trend' },
              ],
            },
          ],
        },
      }],
    });
  });

  it('restores default-following on reset when already on the mode default preset, while keeping the height mode', async () => {
    const { storage, flush, renderWorkspace } = setup();
    const resizedOld: WorkspaceState = {
      version: 2,
      preset: 'fit-step',
      layout: {
        mode: 'fit',
        root: {
          type: 'branch',
          dir: 'row',
          sizes: [400_000, 600_000],
          children: [
            { type: 'group', panels: ['tree'], active: 'tree' },
            {
              type: 'branch',
              dir: 'column',
              sizes: [450_000, 550_000],
              children: [
                {
                  type: 'branch',
                  dir: 'row',
                  sizes: [500_000, 500_000],
                  children: [
                    { type: 'group', panels: ['source'], active: 'source' },
                    { type: 'group', panels: ['average'], active: 'average' },
                  ],
                },
                { type: 'group', panels: ['trend'], active: 'trend' },
              ],
            },
          ],
        },
      },
    };
    storage.setItem(`${KEY}:v2`, JSON.stringify(resizedOld));

    const view = render(renderWorkspace(false));
    await screen.findByRole('tab', { name: 'Source' });
    await userEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => expect(flush()?.arranged).toBe(false));
    expect(fitMode()).toBe('fit');

    view.rerender(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(flush()?.layout).toMatchObject({
      mode: 'fit',
      root: {
        type: 'branch',
        dir: 'row',
        children: [
          { type: 'branch', dir: 'column', children: [{ type: 'group', panels: ['tree'] }, { type: 'branch', dir: 'row' }] },
          { type: 'branch', dir: 'column', children: [{ type: 'group', panels: ['trend'] }, { type: 'group', panels: ['raw'] }] },
        ],
      },
    });
  });

  it('keeps an old four-column Fit layout arranged without losing distribution or equipment slots', async () => {
    const { storage, flush } = setup();
    const oldFourCol: WorkspaceState = {
      version: 2,
      preset: 'fit-step',
      layout: {
        mode: 'fit',
        root: {
          type: 'branch',
          dir: 'row',
          sizes: [150_000, 350_000, 250_000, 250_000],
          children: [
            { type: 'group', panels: ['tree'], active: 'tree' },
            { type: 'group', panels: ['source'], active: 'source' },
            { type: 'group', panels: ['distribution'], active: 'distribution' },
            { type: 'group', panels: ['equipment'], active: 'equipment' },
          ],
        },
      },
    };
    storage.setItem(`${KEY}:v2`, JSON.stringify(oldFourCol));

    const view = render(
      <I18nProvider>
        <PanelWorkspace
          label={title('Workspace')}
          persistKey="hw-c2"
          persistence={{ key: KEY, storage }}
          panels={[tree, source]}
          awayPanels={['distribution', 'equipment']}
          presets={[{ id: 'fit-step', label: title('Fit'), layout: branch('row', [25, 75], group('tree'), group('source')) }]}
          initialPreset="fit-step"
          initialMode="fit"
          compactBelow={0}
        />
      </I18nProvider>,
    );
    await screen.findByRole('tab', { name: 'Source' });

    // Re-add distribution first: must return to its saved slot (between source and equipment placeholder), not below.
    view.rerender(
      <I18nProvider>
        <PanelWorkspace
          label={title('Workspace')}
          persistKey="hw-c2"
          persistence={{ key: KEY, storage }}
          panels={[tree, source, { ...distribution, placement: 'below' }]}
          awayPanels={['equipment']}
          presets={[{ id: 'fit-step', label: title('Fit'), layout: branch('row', [25, 75], group('tree'), group('source')) }]}
          initialPreset="fit-step"
          initialMode="fit"
          compactBelow={0}
        />
      </I18nProvider>,
    );
    await screen.findByRole('tab', { name: 'Distribution' });
    expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['distribution']]);

    // Re-add equipment second: must return to its saved fourth column with exact original widths.
    view.rerender(
      <I18nProvider>
        <PanelWorkspace
          label={title('Workspace')}
          persistKey="hw-c2"
          persistence={{ key: KEY, storage }}
          panels={[tree, source, { ...distribution, placement: 'below' }, { ...equipment, placement: 'below' }]}
          presets={[{ id: 'fit-step', label: title('Fit'), layout: branch('row', [25, 75], group('tree'), group('source')) }]}
          initialPreset="fit-step"
          initialMode="fit"
          compactBelow={0}
        />
      </I18nProvider>,
    );
    await screen.findByRole('tab', { name: 'Equipment' });
    expect(groupsOnScreen()).toEqual([['tree'], ['source'], ['distribution'], ['equipment']]);
    // Switching mode persists `arranged: true` and keeps all four columns with original proportions.
    await switchMode('stack');
    await waitFor(() => expect(fitMode()).toBe('stack'));
    const stacked = flush();
    expect(stacked?.arranged).not.toBe(false);
    expect(stacked?.layout).toMatchObject({
      mode: 'stack',
      rows: [{ node: { type: 'branch', dir: 'row', sizes: [150_000, 350_000, 250_000, 250_000] } }],
    });
  });
});
