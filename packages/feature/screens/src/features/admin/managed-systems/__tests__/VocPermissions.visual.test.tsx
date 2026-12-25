import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { SystemVocPermissions, type SystemPermissionRow } from '../VocPermissions';
import { ListHost } from './listHost';

const mock = vi.hoisted(() => ({ modes: {} as Record<string, 'open' | 'restricted'> }));
// The workspace-admin source (#3344) answers allowed; this file covers the editor body.
vi.mock('../../../../lib/api/admin-read-denial', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../lib/api/admin-read-denial')>(),
  useWorkspaceAdmin: () => ({ allowed: true, pending: false, failed: false, refetch: vi.fn() }),
}));
vi.mock('../useVocPermissions', async importOriginal => ({
  ...await importOriginal<typeof import('../useVocPermissions')>(),
  useVocPermissions: () => ({
    ready: true, busy: false, known: () => true, drafts: {}, notice: null, batch: {},
    saved: (id: string) => ({ mode: mock.modes[id] ?? 'open', people: id === 'a' ? ['person-1', 'person-2'] : [] }),
  }),
}));
const rows: SystemPermissionRow[] = ['Power BI', 'Tableau', 'Looker', 'Metabase', 'Grafana'].map((name, i) => ({
  key: String(i), id: String.fromCharCode(97 + i), name, kind: 'manual', platform: false, archived: false,
}));
function mount(hiddenCount = 0) {
  render(<QueryClientProvider client={new QueryClient()}><HostSeamProvider value={{ canLink: () => false, Link: () => null, notifyError: () => {}, notifySuccess: () => {}, notify: () => 'n', dismiss: () => {}, useHere: () => '/' }}>
    <SystemVocPermissions rows={rows} fallback={null} renderList={parts => <ListHost {...parts} hiddenCount={hiddenCount} />} renderDetail={() => null} />
  </HostSeamProvider></QueryClientProvider>);
}
function ask(action: string, ...names: string[]) {
  for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name: `${name} 선택` }));
  fireEvent.click(screen.getByRole('button', { name: action }));
  return screen.getByRole('dialog');
}
beforeEach(() => { mock.modes = { a: 'restricted' }; });
afterEach(cleanup);

describe('VOC permission confirmation', () => {
  it('says how many of the selected systems the filter hides', () => {
    mount(1);
    expect(ask('모두로', 'Power BI', 'Tableau')).toHaveAccessibleDescription('2개 선택 · 필터로 숨겨진 1개 포함');
  });
  it('folds more than three names and gives the complete list', () => {
    mount();
    const dialog = ask('지정한 사람만으로', ...rows.map(row => row.name));
    const summary = within(dialog).getByText('Tableau, Looker, Metabase 외 1개');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    const items = within(summary.closest('details') ?? dialog).getAllByRole('listitem', { hidden: true });
    expect(items.map(item => item.textContent)).toEqual(['Tableau', 'Looker', 'Metabase', 'Grafana']);
    expect(within(dialog).getByText('4개는 지정한 사람이 없어 Admin만 등록 가능: Tableau, Looker, Metabase 외 1개')).toBeInTheDocument();
  });
  it('separates changed and unchanged systems and answers with the choice', async () => {
    mount();
    const dialog = ask('지정한 사람만으로', 'Power BI', 'Tableau');
    expect(within(dialog).getByText('변경 1개').nextSibling).toHaveTextContent('Tableau');
    expect(within(dialog).getByText('이미 같은 설정 1개').nextSibling).toHaveTextContent('Power BI');
    expect(within(dialog).getByRole('button', { name: '취소' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: '1개 시스템에 적용' }));
    await waitFor(() => expect(screen.getByTestId('answer')).toHaveTextContent('restricted true'));
    fireEvent.click(screen.getByRole('button', { name: '모두로' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId('answer')).toHaveTextContent('open false'));
  });
  it('disables a zero-change apply with an associated reason', () => {
    mount();
    const apply = within(ask('지정한 사람만으로', 'Power BI')).getByRole('button', { name: '0개 시스템에 적용' });
    expect(apply).toBeDisabled();
    expect(apply).toHaveAccessibleDescription('선택한 시스템이 이미 같은 설정입니다. 변경할 시스템이 없습니다.');
  });
  it('exposes the saved mode and people count of each system as text', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Power BI VOC 등록 설정, 현재 지정 2명' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tableau VOC 등록 설정, 현재 모두' })).toBeInTheDocument();
  });
});
