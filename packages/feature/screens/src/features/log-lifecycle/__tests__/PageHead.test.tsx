import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleApi, Presentation, Project, ReadState, ScreenProps } from '../contracts';
import { ModelsScreen } from '../ModelsScreen';
import { RequestsScreen, QueueWindow } from '../RequestsScreen';
import { protectedFixtures, ProjectScreen } from './presentation';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';

const project: Project = { id: 'project', modelId: 'model', model: { code: 'SYNTHETIC', name: 'Fixture', vendorName: 'Fixture' }, softwareId: null, stage: 'alpha', kind: 'new', owner: { id: 'actor', displayName: 'Fixture' }, targetDate: null, nextStages: ['beta', 'cancelled'], reopenTo: null, openRound: null, gateTarget: 'beta', gate: { latest: null }, version: '1' };
const page = vi.fn<Presentation['page']>(parts => <section data-testid="page"><h1>{parts.title}</h1>{parts.primaryAction && <button type="button">{parts.primaryAction.label}</button>}{parts.secondaryActions?.map(action => <button key={action.label} type="button" onClick={action.onSelect}>{action.label}</button>)}{parts.children}</section>);
const ui: Presentation = { page, table: () => null, drawer: parts => <div role="dialog">{parts.body}</div>, timeline: () => null, trust: () => null };
function props(p = project): ScreenProps {
  const values: Record<string, unknown> = { projectDetail: p, roundWorkspace: { project: p, materials: { rows: [] }, rounds: [] }, models: { rows: [], total: 0 }, requests: { rows: [], total: 0 }, queueStatus: { runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true }, immediateLimit: 2, serverAt: '2026-11-15T00:00:00Z', withinWindow: false } };
  const api: LifecycleApi = { useRead: <T,>(name: string): ReadState<T> => ({ status: 'done', data: values[name] as T, retry: vi.fn() }), useAction: () => ({ pending: false, run: vi.fn() }) };
  return { api, ui, actorId: 'actor', canProject: true, canRound: true, setSelection: vi.fn() };
}
afterEach(() => { cleanup(); page.mockClear(); });
describe('lifecycle page head', () => {
  it.each([true, false])('draws one workspace upload panel when Round manage is %s', canRound => {
    render(<MenuQueryHost navigate={vi.fn()}><ProjectScreen {...props()} projectId="project" canRound={canRound} /></MenuQueryHost>);
    expect(page.mock.calls.at(-1)?.[0].primaryAction).toBeUndefined();
    expect(screen.getAllByTestId('page')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { name: '다음 로그 올리기' })).toHaveLength(1);
    expect(screen.queryByText('차수 관리 권한이 없습니다.') !== null).toBe(!canRound);
  });
  it('shows the round management permission reason in the Logs panel', () => {
    render(<MenuQueryHost navigate={vi.fn()}><ProjectScreen {...props()} projectId="project" canRound={false} /></MenuQueryHost>);
    expect(screen.getByRole('region', { name: '받은 로그' })).toHaveTextContent('차수 관리 권한이 없습니다.');
  });
  it('places the workspace and history tabs above their panels', () => {
    render(<MenuQueryHost navigate={vi.fn()}><ProjectScreen {...props()} projectId="project" /></MenuQueryHost>);
    const panel = screen.getByRole('tabpanel', { name: '작업 공간' });
    expect(screen.getByRole('tablist').compareDocumentPosition(panel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(panel).toContainElement(screen.getByRole('button', { name: '설비 자료 0개' }));
  });
  it.each([
    { lang: 'ko', softwareLabel: null, label: 'SW 미지정' },
    { lang: 'ko', softwareLabel: '3.2.1', label: 'SW 3.2.1' },
    { lang: 'en', softwareLabel: null, label: 'SW not set' },
    { lang: 'en', softwareLabel: '3.2.1', label: 'SW 3.2.1' },
  ] as const)('shows "$label" in the $lang workspace header', ({ lang, softwareLabel, label }) => {
    render(<MenuQueryHost navigate={vi.fn()} lang={lang}><ProjectScreen {...props({ ...project, softwareLabel })} projectId="project" /></MenuQueryHost>);
    expect(within(screen.getByTestId('workspace-summary')).getByText(label)).toBeVisible();
  });
  it.each([
    { lang: 'ko', name: '설비 자료 0개' },
    { lang: 'en', name: 'Equipment materials (0)' },
  ] as const)('turns the $lang materials disclosure arrow only while expanded', ({ lang, name }) => {
    render(<MenuQueryHost navigate={vi.fn()} lang={lang}><ProjectScreen {...props()} projectId="project" /></MenuQueryHost>);
    const disclosure = screen.getByRole('button', { name });
    const arrow = disclosure.querySelector('svg[aria-hidden="true"]');
    expect(arrow).toBeInTheDocument();
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(arrow).not.toHaveClass('rotate-180');

    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(arrow).toHaveClass('rotate-180');

    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(arrow).not.toHaveClass('rotate-180');
  });
  it('keeps cancellation and reopening in the development project management drawer', () => {
    const view = render(<MenuQueryHost navigate={vi.fn()}><ProjectScreen {...props()} projectId="project" /></MenuQueryHost>);
    fireEvent.click(screen.getByRole('button', { name: '개발 건 관리' }));
    expect(screen.getByRole('button', { name: '베타로 이동' })).toBeVisible();
    expect(screen.getByRole('button', { name: '개발 건 취소' })).toBeVisible();
    view.rerender(<MenuQueryHost navigate={vi.fn()}><ProjectScreen {...props({ ...project, stage: 'cancelled', nextStages: [], reopenTo: 'alpha' })} projectId="project" /></MenuQueryHost>);
    expect(screen.getByRole('button', { name: '개발 건 재개' })).toBeVisible();
  });
  it.each([ModelsScreen, RequestsScreen])('declares exactly one page for a list', Component => {
    render(<MenuQueryHost navigate={vi.fn()}><Component {...protectedFixtures(props())} /></MenuQueryHost>);
    expect(screen.getAllByTestId('page')).toHaveLength(1);
  });
  it('keeps the outside-window warning visible in compact mode', () => {
    render(<QueueWindow api={props().api} compact />);
    expect(screen.getByText('시간대 밖')).toBeVisible();
    expect(screen.getByText(/실행 시간대 평일 09–18/)).toBeVisible();
  });
});
