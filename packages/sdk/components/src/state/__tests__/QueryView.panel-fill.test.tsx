import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { I18nProvider, type QueryState } from '@ap/kernel';
import { DockChartPaneId } from '../../dock/DockChartHead';
import { QueryView } from '../../StateView';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';

afterEach(cleanup);

const panel = { title: '추세', kind: 'chart', height: 400 } as const;
const reply = (outcome: ApiResponse<string>['outcome']): ApiResponse<string> => ({
  outcome, data: outcome === 'ok' ? '결과 A' : null, assessments: [], trust: null, correlationId: 'trace-A',
});
const query = (response: ApiResponse<string> | null): QueryState<string> => ({
  status: response ? 'done' : 'loading', response, refetch: vi.fn(), missing: [], completedAt: null,
});

function View({ result, fill, workspace = false }: { result: QueryState<string>; fill?: boolean; workspace?: boolean }) {
  return <I18nProvider>
    <InWorkspacePanelProvider value={workspace}><DockChartPaneId.Provider value={workspace ? 'pane' : null}>
      <QueryView query={result} panel={fill === undefined ? panel : { ...panel, fill }}>{data => <p>{data}</p>}</QueryView>
    </DockChartPaneId.Provider></InWorkspacePanelProvider>
  </I18nProvider>;
}

it('extends each page-flow panel wrapper only when fill is enabled', () => {
  const result = query(reply('ok'));
  const { rerender } = render(<View result={result} />);
  const frame = screen.getByRole('region', { name: panel.title });
  const resultWrapper = screen.getByText('결과 A').parentElement!;
  const content = resultWrapper.parentElement!;
  const body = content.parentElement!;
  const defaultMarkup = frame.outerHTML;

  for (const wrapper of [frame, body, resultWrapper]) {
    expect(wrapper).not.toHaveClass('flex');
    expect(wrapper).not.toHaveClass('flex-auto');
    expect(wrapper).not.toHaveClass('flex-col');
  }
  expect(content).toHaveClass('flex', 'flex-col');
  expect(content).not.toHaveClass('flex-auto');

  rerender(<View result={result} fill />);
  expect.soft(frame).toHaveClass('flex', 'flex-auto', 'flex-col');
  expect.soft(body).toHaveClass('flex', 'flex-auto', 'flex-col');
  expect.soft(content).toHaveClass('flex', 'flex-auto', 'flex-col');
  expect.soft(resultWrapper).toHaveClass('flex', 'flex-auto', 'flex-col');
  expect(content).toHaveStyle({ minHeight: '400px' });

  rerender(<View result={result} fill={false} />);
  expect(frame.outerHTML).toBe(defaultMarkup);
});

it('keeps loading, empty and error inside the same filling content box', () => {
  const { rerender } = render(<View result={query(null)} fill />);
  const frame = screen.getByRole('region', { name: panel.title });
  const loading = within(frame).getByRole('status', { name: '불러오는 중…' });
  const content = loading.parentElement!;
  expect(content).toHaveClass('flex-auto');
  expect(content).toHaveStyle({ minHeight: '400px' });
  expect(loading).toHaveClass('flex-1');

  for (const outcome of ['empty', 'error'] as const) {
    rerender(<View result={query(reply(outcome))} fill />);
    const state = within(frame).getByRole('group', { name: panel.title });
    expect(state.parentElement).toBe(content);
    expect(state).toHaveClass('flex-1');
    expect(content).toHaveStyle({ minHeight: '400px' });
  }
});

it('keeps the workspace panel markup when fill is enabled', () => {
  const result = query(reply('ok'));
  const { rerender } = render(<View result={result} workspace />);
  const frame = screen.getByRole('region', { name: panel.title });
  const defaultMarkup = frame.outerHTML;
  expect(frame).toHaveClass('h-full');

  rerender(<View result={result} workspace fill />);
  expect(frame.outerHTML).toBe(defaultMarkup);
});

it('lets a filling KPI panel grow its card grid without losing the grid', () => {
  const kpi = { title: '지표 요약', kind: 'kpi', height: 120, columns: ['A', 'B'] } as const;
  const KpiView = ({ fill }: { fill?: boolean }) => <I18nProvider>
    <QueryView query={query(reply('ok'))} panel={fill === undefined ? kpi : { ...kpi, fill }}>{data => <p>{data}</p>}</QueryView>
  </I18nProvider>;
  const { rerender } = render(<KpiView />);
  const grid = screen.getByText('결과 A').parentElement!;
  expect(grid).toHaveClass('grid', 'grid-flow-col');
  expect(grid).not.toHaveClass('flex-auto');

  rerender(<KpiView fill />);
  expect(grid).toHaveClass('grid', 'grid-flow-col', 'flex-auto');
});
