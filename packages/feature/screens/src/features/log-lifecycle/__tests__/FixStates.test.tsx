import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { Presentation, RoundDetail, ScreenProps } from '../contracts';
import { GatePanel } from '../GatePanel';
import { ModelsScreen } from '../ModelsScreen';
import { RequestsScreen } from '../RequestsScreen';
import { StageStepper } from '../presentation';
import { protectedFixtures } from './presentation';

const ui: Presentation = { page: p => p.children, table: p => <>{p.pageControls}{p.emptyAction}</>, drawer: () => null, timeline: () => null, trust: () => null };
function props(state: Record<string, string> = {}): ScreenProps {
  return { ui, actorId: 'actor', canProject: true, canRound: true, setSelection: vi.fn(), state, setState: vi.fn(), api: { useRead: <T,>(name: string) => ({ status: 'done', data: name === 'queueStatus' ? null : { rows: [], total: 0 } as T, retry: vi.fn() }), useAction: () => ({ pending: false, run: vi.fn() }) } };
}
const round = (allowed: string[]): RoundDetail => ({ id: 'round', projectId: 'project', seq: 1, stage: 'alpha', status: 'open', version: '1', createdAt: '', specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: [], decisions: { approved: { allowed: allowed.includes('approved'), reasons: [] }, rejected: { allowed: allowed.includes('rejected'), reasons: [] }, exception: { allowed: allowed.includes('exception'), reasons: [] } }, basis: {} } });

it('requires an explicit server-allowed Gate decision and a reason, and reconciles availability', async () => {
  const p = props(); const user = userEvent.setup();
  const view = render(<GatePanel {...p} round={round(['rejected', 'exception'])} />);
  expect(screen.getByRole('radio', { name: '승인' })).not.toBeChecked();
  expect(screen.getByRole('radio', { name: '거절' })).not.toBeChecked();
  await user.click(screen.getByRole('radio', { name: '거절' }));
  expect(screen.getByRole('button', { name: /결정 기록/ })).toBeEnabled();
  await user.type(screen.getByRole('textbox', { name: '결정 사유 (한 줄)' }), '재검증 필요');
  expect(screen.getByRole('button', { name: /결정 기록/ })).toBeEnabled();
  view.rerender(<GatePanel {...p} round={round([])} />);
  expect(screen.getAllByRole('radio').every(r => r.getAttribute('aria-checked') === 'false')).toBe(true);
  expect(screen.getByRole('button', { name: /결정 기록/ })).toBeDisabled();
});

it.each([{ state: 'failed' }, { modelId: 'model' }, { priority: '1' }, { requestedFrom: '2026-11-01T12:00' }, { requestedTo: '2026-11-08T12:00' }])('explains filtered empty requests and clears every filter atomically: %o', async state => {
  // Queue settings are an independent read, so only the request empty state is asserted.
  const p = props(state); render(<RequestsScreen {...protectedFixtures(p)} />);
  expect(screen.getByText('조건에 맞는 검증 실행 요청이 없습니다. 필터를 변경하거나 해제해 주세요.')).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name: '필터 해제' }));
  expect(p.setState).toHaveBeenCalledTimes(1);
  expect(p.setState).toHaveBeenCalledWith({ state: undefined, priority: undefined, modelId: undefined, requestedFrom: undefined, requestedTo: undefined, page: undefined });
});

it('marks completed stages with checks while cancellation invents no completed history', () => {
  const view = render(<StageStepper stage="alpha" />);
  const steps = screen.getAllByRole('listitem');
  const first = steps[0], upcoming = steps[3];
  if (!first || !upcoming) throw new Error('Missing development steps');
  expect(within(first).queryByText('1')).toBeNull();
  expect(within(first).getByText('완료')).toBeTruthy();
  expect(steps[2]).toHaveAttribute('aria-current', 'step');
  expect(within(upcoming).getByText('4')).toBeTruthy();
  view.rerender(<StageStepper stage="cancelled" />);
  expect(screen.queryAllByText('완료', { selector: '.sr-only' })).toHaveLength(0);
});


it('MEN-50 shows and clears the model ID condition even for empty results', async () => {
  const p = props({ modelId: '00000003-0000-4000-8000-000000000001' });
  render(<ModelsScreen {...p} />);
  expect(screen.getByText('조건에 맞는 모델이 없습니다. 검색·필터를 변경해 주세요.')).toBeVisible();
  await userEvent.setup().click(screen.getByRole('button', { name: '모델 ID 조건 해제' }));
  expect(p.setState).toHaveBeenCalledWith({ modelId: undefined, page: undefined });
});
it('marks the filter disclosure with the chevron icon, not a text glyph (#3728)', () => {
  render(<RequestsScreen {...protectedFixtures(props())} state={{}} />);
  const filters = screen.getByRole('button', { name: '추가 필터 (0)' });
  expect(filters.querySelector('svg')).not.toBeNull();
  expect(filters.textContent).toBe('추가 필터 (0)');
});
it('MEN-50 keeps invalid model input local instead of committing the URL', async () => {
  const p = props(); render(<RequestsScreen {...protectedFixtures(p)} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '추가 필터 (0)' }));
  await user.type(screen.getByLabelText('모델 ID'), 'A-100');
  await user.tab();
  expect(screen.getByLabelText('모델 ID')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByText('모델 ID는 UUID 형식이어야 합니다.')).toBeVisible();
  expect(p.setState).not.toHaveBeenCalled();
});
