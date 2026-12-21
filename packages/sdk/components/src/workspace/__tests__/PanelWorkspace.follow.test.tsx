import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(cleanup);

const KEY = 'test:follow-dom';
const title = (value: string) => ({ ko: value, en: value });
const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: PanelWorkspaceLayout[]): PanelWorkspaceLayout =>
  ({ type: 'branch', dir, sizes, children });
const panel = (id: string, name: string) => ({ id, title: title(name), render: () => <div>{name} body</div> });

const source = { ...panel('source', 'Source'), primary: true };
const tab = panel('tab', 'Tab');
const side = panel('side', 'Side');
const raw = panel('raw', 'Raw');

const FIT_BASE = branch('row', [60, 40], group('source', 'tab'), group('side'));
const FIT_RAW = branch('row', [60, 40], group('source', 'tab'), branch('column', [50, 50], group('side'), group('raw')));
const STACK_BASE = branch('column', [1, 1], group('source', 'tab'), group('side'));
const STACK_RAW = branch('column', [1, 1, 1], group('source', 'tab'), group('side'), group('raw'));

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
        persistKey="follow-dom"
        persistence={{ key: KEY, storage }}
        panels={withRaw ? [source, tab, side, raw] : [source, tab, side]}
        presets={[
          { id: 'fit-step', label: title('Fit'), layout: withRaw ? FIT_RAW : FIT_BASE },
          { id: 'stack-step', label: title('Stack'), layout: withRaw ? STACK_RAW : STACK_BASE },
        ]}
        initialPreset="fit-step"
        stackPreset="stack-step"
        initialMode="fit"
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

describe('PanelWorkspace: tab activation and mode-only switch while following (#4443 C2)', () => {
  it('T2 (C2): clicking a tab does not freeze a default Fit layout when the declaration revision changes', async () => {
    const { renderWorkspace } = setup();
    const view = render(renderWorkspace(false));
    await screen.findByRole('tab', { name: 'Source' });

    // Select another tab in the same group (not an arrangement edit).
    await userEvent.click(screen.getByRole('tab', { name: 'Tab' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Tab' })).toHaveAttribute('aria-selected', 'true'));

    // Now the declaration revision changes and adds 'raw' in its own split.
    view.rerender(renderWorkspace(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(groupsOnScreen()).toEqual([['source', 'tab'], ['side'], ['raw']]);
  });

  it('T3 (C2): clicking a tab after reset preserves the front tab across reload while staying default-following', async () => {
    const { storage, flush, renderWorkspace } = setup();
    const arranged: WorkspaceState = {
      version: 2,
      preset: 'fit-step',
      layout: {
        mode: 'fit',
        root: {
          type: 'branch',
          dir: 'row',
          sizes: [400_000, 600_000],
          children: [
            { type: 'group', panels: ['source', 'tab'], active: 'source' },
            { type: 'group', panels: ['side'], active: 'side' },
          ],
        },
      },
    };
    storage.setItem(`${KEY}:v2`, JSON.stringify(arranged));

    const view = render(renderWorkspace(false));
    await screen.findByRole('tab', { name: 'Source' });
    await userEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => expect(flush()?.arranged).toBe(false));

    await userEvent.click(screen.getByRole('tab', { name: 'Tab' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Tab' })).toHaveAttribute('aria-selected', 'true'));
    const saved = flush();
    expect(saved?.arranged).toBe(false);
    view.unmount();

    // Reload the exact saved record: 'Tab' must stay selected in front.
    render(renderWorkspace(false));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Tab' })).toHaveAttribute('aria-selected', 'true'));
    expect(flush()?.arranged).toBe(false);
  });

  it('T4 (C2): mode switches without stackPreset keep following when the declaration revision changes', async () => {
    const { renderWorkspace } = setup();
    const noStackPreset = (withRaw: boolean) => renderWorkspace(withRaw, {
      stackPreset: undefined,
      presets: [{ id: 'fit-step', label: title('Fit'), layout: withRaw ? FIT_RAW : FIT_BASE }],
    });
    const view = render(noStackPreset(false));
    await screen.findByRole('tab', { name: 'Source' });

    await switchMode('stack');
    await waitFor(() => expect(document.querySelector('[data-workspace-mode]')).toHaveAttribute('data-workspace-mode', 'stack'));
    await switchMode('fit');
    await waitFor(() => expect(document.querySelector('[data-workspace-mode]')).toHaveAttribute('data-workspace-mode', 'fit'));

    view.rerender(noStackPreset(true));
    await screen.findByRole('tab', { name: 'Raw' });
    expect(groupsOnScreen()).toEqual([['source', 'tab'], ['side'], ['raw']]);
  });
});
