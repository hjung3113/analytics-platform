import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel } from '../PanelWorkspace';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });

describe('Item 4: PanelWorkspace keeps panel render functions stable across dock edits', () => {
  it('does not re-render untouched panel bodies on tab switch or sash resize', async () => {
    const counts = { a: 0, b: 0, c: 0 };
    const panels: PanelWorkspacePanel[] = [
      { id: 'a', title: { ko: '패널 A', en: 'Panel A' }, primary: true, render: () => { counts.a += 1; return <div>Body A</div>; } },
      { id: 'b', title: { ko: '패널 B', en: 'Panel B' }, render: () => { counts.b += 1; return <div>Body B</div>; } },
      { id: 'c', title: { ko: '패널 C', en: 'Panel C' }, render: () => { counts.c += 1; return <div>Body C</div>; } },
    ];
    const layout: PanelWorkspaceLayout = {
      type: 'branch', dir: 'row', sizes: [40, 60],
      children: [
        { type: 'group', panels: ['a'], active: 'a' },
        { type: 'group', panels: ['b', 'c'], active: 'b' },
      ],
    };

    render(
      <I18nProvider>
        <PanelWorkspace
          label={{ ko: "작업 영역", en: "Stable workspace" }}
          persistKey="stable-render-test"
          persistence={{ key: 'stable-render-test', storage: memoryStorage() }}
          panels={panels}
          presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout }]}
          initialPreset="default"
        />
      </I18nProvider>,
    );

    await waitFor(() => expect(screen.getByText('Body A')).toBeInTheDocument());
    await flush();
    const afterMount = { ...counts };
    expect(afterMount.a).toBeGreaterThan(0);
    expect(afterMount.b).toBeGreaterThan(0);
    expect(afterMount.c).toBeGreaterThan(0);

    // 1. Switch tab from B to C: Panel A's render function must NOT re-run.
    const tabC = screen.getByRole('tab', { name: '패널 C' });
    fireEvent.keyDown(tabC, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('tab', { name: '패널 C', selected: true })).toBeInTheDocument());
    expect(counts.a).toBe(afterMount.a);
    expect(counts.b).toBe(afterMount.b);
    expect(counts.c).toBe(afterMount.c);

    // 2. Keyboard sash resize: NONE of the panel bodies should re-render.
    const separator = screen.getAllByRole('separator').find(item => item.getAttribute('aria-orientation') === 'vertical')!;
    const share = separator.getAttribute('aria-valuenow');
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    await waitFor(() => expect(separator).not.toHaveAttribute('aria-valuenow', share));
    expect(counts.a).toBe(afterMount.a);
    expect(counts.b).toBe(afterMount.b);
    expect(counts.c).toBe(afterMount.c);
  });
});
