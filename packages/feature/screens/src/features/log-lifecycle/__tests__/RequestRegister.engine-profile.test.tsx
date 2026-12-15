import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { LifecycleApi, ReadState, ScreenProps } from '../contracts';
import { RequestDrawer, RequestRegister, RequestsScreen } from '../RequestsScreen';
import { fakeUi, protectedFixtures } from './presentation';

const profileLabel = '실행 프로파일';
const defaultProfile = 'VF stable';
const profiles = [defaultProfile, 'VF canary', 'Validator stable', 'none'];

function propsFor(engineProfiles = profiles, engineProfileRef: string | null = defaultProfile, unclaimedProfiles: string[] = []) {
  const profile = { id: 'request-a', roundId: 'round-a', state: 'queued', createdAt: '2026-12-10T00:00:00Z', requestedBy: {}, attempts: [], engineProfileRef };
  const data: Record<string, unknown> = {
    queueStatus: {
      engineProfiles, defaultEngineProfile: engineProfiles.includes(defaultProfile) ? defaultProfile : null, unclaimedProfiles,
      runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: true },
      immediateLimit: 5, serverAt: '2026-12-10T00:00:00Z', withinWindow: true,
    },
    requests: { rows: [profile], total: 1 },
    requestDetail: profile,
  };
  const run = vi.fn().mockResolvedValue({ outcome: 'ok', data: {}, fieldErrors: [], version: null });
  const retry = vi.fn();
  const api: LifecycleApi = {
    useRead: <T,>(name: string): ReadState<T> => ({ status: 'done', data: (data[name] ?? null) as T | null, retry }),
    useAction: () => ({ pending: false, run }),
  };
  const props: ScreenProps = { api, ui: fakeUi(), actorId: 'actor', canProject: true, canRound: true, setSelection: vi.fn() };
  return { props, run, retry, setCatalog(engineProfiles: string[], defaultEngineProfile: string | null) {
    data.queueStatus = { ...(data.queueStatus as object), engineProfiles, defaultEngineProfile };
  } };
}

function register(engineProfiles?: string[]) {
  const { props, run } = propsFor(engineProfiles);
  render(<RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />);
  return run;
}

it('hides the profile field when the catalog is empty', () => {
  register([]);
  expect(screen.queryByText(profileLabel)).not.toBeInTheDocument();
});

it('preselects the workspace default', () => {
  register();
  expect(screen.getByRole('combobox', { name: profileLabel })).toHaveTextContent(defaultProfile);
});

it.each([['"VF canary"', 'VF canary'], ['"none"', 'none'], ['프로파일 없음', null]])('submits %s as the selected profile', async (label, engineProfileRef) => {
  const run = register();
  fireEvent.click(screen.getByRole('combobox', { name: profileLabel }));
  fireEvent.click(await screen.findByRole('option', { name: label }));
  fireEvent.click(screen.getByRole('button', { name: '요청 등록' }));
  expect(run).toHaveBeenCalledWith({ roundId: 'round-a', priority: 1, immediate: false, engineProfileRef });
});

it('shows the stored profile on the request row', () => {
  const { props } = propsFor([], 'Historical VF');
  render(<RequestsScreen {...protectedFixtures(props)} />);
  expect(screen.getByText('"Historical VF"')).toBeInTheDocument();
});

it('shows the stored profile in the request drawer', () => {
  const { props } = propsFor([], 'Historical VF');
  render(<RequestDrawer {...protectedFixtures(props)} requestId="request-a" onClose={vi.fn()} />);
  expect(screen.getByText(/Historical VF/)).toBeInTheDocument();
});

it('shows the queue note only for an exact non-null profile in the request drawer', () => {
  const note = '이 프로파일을 처리하는 작업자가 최근 요청을 가져가지 않았습니다. 프로파일 이름과 작업자 배포를 확인하세요.';
  const drawer = (ref: string | null) => <RequestDrawer {...protectedFixtures(propsFor([], ref, [defaultProfile]).props)} requestId="request-a" onClose={vi.fn()} />;
  const view = render(drawer(defaultProfile));
  expect(screen.getByText(note)).toBeVisible();
  view.rerender(<MenuQueryHost lang="en">{drawer(defaultProfile)}</MenuQueryHost>);
  expect(screen.getByText('No worker has recently picked up a request for this profile. Check the profile name and worker deployment.')).toBeVisible();
  view.rerender(drawer(defaultProfile.toLowerCase()));
  expect(screen.queryByText(note)).not.toBeInTheDocument();
  view.rerender(drawer(null));
  expect(screen.queryByText(note)).not.toBeInTheDocument();
});

it('says only the profile note, not the run-window hint, when both would apply to a request with no attempts', () => {
  const note = '이 프로파일을 처리하는 작업자가 최근 요청을 가져가지 않았습니다. 프로파일 이름과 작업자 배포를 확인하세요.';
  const windowHint = '작업자가 아직 가져가지 않았습니다. 실행 시간대를 확인해 주세요.';
  const drawer = (unclaimed: string[]) => <RequestDrawer {...protectedFixtures(propsFor([], defaultProfile, unclaimed).props)} requestId="request-a" onClose={vi.fn()} />;
  const view = render(drawer([defaultProfile]));
  expect(screen.getByText(note)).toBeVisible();
  expect(screen.queryByText(windowHint)).not.toBeInTheDocument();
  view.rerender(drawer([]));
  expect(screen.queryByText(note)).not.toBeInTheDocument();
  expect(screen.getByText(windowHint)).toBeVisible();
});

it('does not show the queue note once the request is no longer waiting', () => {
  const { props } = propsFor([], defaultProfile, [defaultProfile]);
  const done = { id: 'request-a', roundId: 'round-a', state: 'succeeded', createdAt: '2026-12-10T00:00:00Z', requestedBy: {}, attempts: [], engineProfileRef: defaultProfile };
  const useRead = props.api.useRead;
  const api: LifecycleApi = { ...props.api, useRead: (<T,>(name: string, params: Record<string, unknown>, enabled?: boolean) => name === 'requestDetail' ? { status: 'done', data: done as T, retry: vi.fn() } : useRead<T>(name, params, enabled)) as LifecycleApi['useRead'] };
  render(<RequestDrawer {...protectedFixtures({ ...props, api })} requestId="request-a" onClose={vi.fn()} />);
  expect(screen.getByText(/VF stable/)).toBeInTheDocument();
  expect(screen.queryByText(/작업자 배포를 확인하세요/)).not.toBeInTheDocument();
});

const refused = { outcome: 'invalid', data: null, fieldErrors: [{ path: ['engineProfileRef'], code: 'unknown_engine_profile' }], version: null };
const profileUnavailable = /선택한 프로파일을 사용할 수 없습니다/;

it.each([
  ['direct', ['VF replacement'], 'VF replacement'],
  ['retry', [], null],
] as const)('keeps the submitted default unavailable after a %s refusal and catalog refresh', async (delivery, refreshed, nextDefault) => {
  const { props, run, retry, setCatalog } = propsFor([defaultProfile]);
  const drawer = <RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />;
  const view = render(drawer);
  const submit = screen.getByRole('button', { name: '요청 등록' });
  run.mockResolvedValueOnce(delivery === 'direct' ? refused : { ...refused, outcome: 'unknown', fieldErrors: [], retry: vi.fn().mockResolvedValue(refused) });
  retry.mockImplementation(() => {
    setCatalog([...refreshed], nextDefault);
    view.rerender(<RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />);
  });
  await act(async () => { fireEvent.click(submit); });
  if (delivery === 'retry') await act(async () => { fireEvent.click(screen.getByRole('button', { name: '같은 요청 다시 확인' })); });

  expect(retry).toHaveBeenCalledOnce();
  const group = screen.getByRole('radiogroup', { name: profileLabel });
  const field = within(group).getByRole('radio', { name: '프로파일 없음' });
  expect(within(group).queryByRole('radio', { checked: true })).not.toBeInTheDocument();
  expect(field).toHaveFocus();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent(profileUnavailable);
  expect(screen.getByRole('alert')).toHaveTextContent(defaultProfile);
  expect(submit).toHaveAttribute('aria-disabled', 'true');
  expect(submit).not.toBeDisabled();
  fireEvent.click(submit);
  expect(run).toHaveBeenCalledTimes(1);

  fireEvent.click(field);
  fireEvent.click(submit);
  expect(run).toHaveBeenLastCalledWith({ roundId: 'round-a', priority: 1, immediate: false, engineProfileRef: null });
});

it('keeps a displayed default when the catalog changes before submission', async () => {
  const { props, run, setCatalog } = propsFor([defaultProfile]);
  const drawer = () => <RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />;
  const view = render(drawer());
  setCatalog([defaultProfile, 'VF replacement'], 'VF replacement');
  view.rerender(drawer());
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '요청 등록' })); });
  expect(run).toHaveBeenCalledWith({ roundId: 'round-a', priority: 1, immediate: false, engineProfileRef: defaultProfile });
});

it.each([1, 20])('keeps the initial control and submits the exact quoted option with %i catalog entries', async (count) => {
  const ref = 'VF "stable" \\ engine';
  const catalog = [ref, ...Array.from({ length: 19 }, (_, index) => `VF ${index + 1}`)];
  const { props, run, setCatalog } = propsFor(catalog.slice(0, count));
  const drawer = () => <RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />;
  const view = render(drawer());
  const role = count === 1 ? 'radiogroup' : 'combobox';
  const otherRole = count === 1 ? 'combobox' : 'radiogroup';
  const trigger = screen.getByRole(role, { name: profileLabel });
  expect(screen.getAllByRole(role, { name: profileLabel })).toHaveLength(1);
  expect(screen.queryByRole(otherRole, { name: profileLabel })).not.toBeInTheDocument();

  setCatalog(count === 1 ? catalog : [ref], null);
  view.rerender(drawer());
  expect(screen.getByRole(role, { name: profileLabel })).toBe(trigger);
  expect(screen.queryByRole(otherRole, { name: profileLabel })).not.toBeInTheDocument();

  if (role === 'radiogroup') {
    const choice = within(trigger).getByRole('radio', { name: JSON.stringify(ref) });
    expect(choice).toBeVisible();
    fireEvent.click(choice);
    expect(choice).toBeChecked();
  } else {
    fireEvent.click(trigger);
    const choice = await screen.findByRole('option', { name: JSON.stringify(ref) });
    expect(choice).toBeVisible();
    fireEvent.click(choice);
    expect(trigger).toHaveTextContent(JSON.stringify(ref));
  }
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '요청 등록' })); });
  expect(run).toHaveBeenCalledWith({ roundId: 'round-a', priority: 1, immediate: false, engineProfileRef: ref });
});

it('keeps the same empty select focused through a refusal and delayed catalog refresh', async () => {
  const { props, run, retry, setCatalog } = propsFor();
  const drawer = () => <RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />;
  const view = render(drawer());
  const trigger = screen.getByRole('combobox', { name: profileLabel });
  const submit = screen.getByRole('button', { name: '요청 등록' });
  let resolveRefresh!: () => void;
  const refreshed = new Promise<void>(resolve => { resolveRefresh = resolve; });
  retry.mockImplementation(async () => {
    await refreshed;
    setCatalog(['VF canary'], 'VF canary');
    view.rerender(drawer());
  });
  run.mockResolvedValueOnce(refused);
  await act(async () => { fireEvent.click(submit); });

  expect(retry).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger);
  expect(trigger).toHaveAttribute('data-placeholder');
  await act(async () => { resolveRefresh(); });

  expect(screen.getByRole('combobox', { name: profileLabel })).toBe(trigger);
  expect(document.activeElement).toBe(trigger);
  expect(trigger).toHaveAttribute('data-placeholder');
  expect(screen.getByRole('alert')).toHaveTextContent(profileUnavailable);
  expect(submit).toHaveAttribute('aria-disabled', 'true');
});

it.each([
  { count: 3, role: 'radiogroup', otherRole: 'combobox' },
  { count: 4, role: 'combobox', otherRole: 'radiogroup' },
] as const)('opens with $role for $count profiles plus the no-profile choice', ({ count, role, otherRole }) => {
  register(profiles.slice(0, count));
  expect(screen.getByRole(role, { name: profileLabel })).toBeVisible();
  expect(screen.queryByRole(otherRole, { name: profileLabel })).not.toBeInTheDocument();
});

it.each([
  { role: 'radio', from: 3, to: 4 },
  { role: 'combobox', from: 4, to: 3 },
] as const)('keeps the selected profile and focused $role through a delayed refresh from $from to $to profiles', async ({ role, from, to }) => {
  const { props, setCatalog } = propsFor(profiles.slice(0, from));
  const drawer = () => <RequestRegister {...props} fixedRound={{ id: 'round-a', seq: 1 }} onClose={vi.fn()} />;
  const view = render(drawer());
  const selection = () => role === 'radio'
    ? within(screen.getByRole('radiogroup', { name: profileLabel })).getByRole('radio', { name: '"VF stable"', checked: true })
    : screen.getByRole('combobox', { name: profileLabel });
  const focused = selection();
  act(() => { focused.focus(); });
  const refresh = Promise.resolve().then(() => {
    setCatalog(profiles.slice(0, to), 'VF canary');
    view.rerender(drawer());
  });
  expect(focused).toHaveFocus();
  await act(async () => { await refresh; });
  expect(selection()).toBe(focused);
  expect(focused).toHaveFocus();
  if (role === 'combobox') expect(focused).toHaveTextContent('"VF stable"');
});

it.each([
  { role: 'radio', extra: [] },
  { role: 'combobox', extra: ['VF stable', 'VF canary'] },
] as const)('shows each full 200-character selection using the $role', async ({ role, extra }) => {
  const prefix = 'VF-' + 'a'.repeat(195);
  const refs = [prefix + '-1', prefix + '-2'];
  register([...refs, ...extra]);
  for (const ref of refs) {
    const quoted = `"${ref}"`;
    if (role === 'radio') {
      const group = screen.getByRole('radiogroup', { name: profileLabel });
      const radio = within(group).getByRole('radio', { name: quoted });
      fireEvent.click(radio);
      expect(radio).toBeChecked();
      expect(within(group).getByText(quoted)).toBeVisible();
    } else {
      const trigger = screen.getByRole('combobox', { name: profileLabel });
      fireEvent.click(trigger);
      fireEvent.click(await screen.findByRole('option', { name: quoted }));
      const description = screen.getByText((_, node) => node?.textContent === quoted, { selector: 'p' });
      expect(description).toBeVisible();
      expect(trigger).toHaveAccessibleDescription(quoted);
    }
  }
});
