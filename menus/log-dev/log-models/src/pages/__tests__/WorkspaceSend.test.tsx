// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { setLastFocusHolder } from '@ap/ui';
import { act } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceSendForm, exportWorkspaceResults } from '../WorkspaceSend';

const { run, report, xlsx } = vi.hoisted(() => ({ run: vi.fn(), report: vi.fn(), xlsx: vi.fn() }));
vi.mock('@ap/components', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/components')>(), useActionOutcome: () => ({ report }), toXlsx: xlsx,
}));
vi.mock('@ap/kernel', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/kernel')>(),
  useI18n: () => ({ t: () => '취소', tx: (text: { ko: string }) => text.ko, lang: 'ko' }),
  useMenuAction: () => ({ run, ready: true, pending: false }),
}));

const roundId = '14470000-0000-4000-8000-000000000393';
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('keeps the recipient and send action together above the validation message', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient: field } = openSend();
  const button = within(dialog).getByRole('button', { name: '보냄 기록' });
  const row = field.parentElement?.parentElement;
  expect(row).toHaveClass('flex', 'items-center');
  expect(row).toContainElement(button);
  expect(field).toHaveClass('h-8');
  expect(button).toHaveClass('h-8');

  fireEvent.click(button);
  expect(row).not.toContainElement(screen.getByText('받는 사람을 입력하세요.'));
});

it('shows a field error for an empty recipient before sending', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient } = openSend();
  fireEvent.click(within(dialog).getByRole('button', { name: '보냄 기록' }));
  expect(recipient).toHaveAccessibleDescription('받는 사람을 입력하세요.');
  expect(run).not.toHaveBeenCalled();
});
it('marks the field required and focuses its inline validation error', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient } = openSend();
  const submit = within(dialog).getByRole('button', { name: '보냄 기록' });
  submit.focus();
  fireEvent.click(submit);
  expect(recipient).toHaveFocus();
  expect(screen.getByText('*')).toBeVisible();
  expect(screen.getByText('받는 사람을 입력하세요.')).not.toHaveAttribute('role');
});

it('focuses the recipient when the server rejects the field', async () => {
  run.mockResolvedValueOnce({ outcome: 'invalid', fieldErrors: [{ path: ['recipient'], code: 'secret_detected' }] });
  report.mockImplementationOnce((_outcome, spec) => spec.onError());
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient: field } = openSend();
  fireEvent.change(field, { target: { value: '합성 검증팀' } });
  const submit = within(dialog).getByRole('button', { name: '보냄 기록' });
  submit.focus();
  fireEvent.click(submit);
  await waitFor(() => expect(field).toHaveFocus());
  expect(screen.getByRole('alert')).toHaveTextContent('받는 사람에서 민감한 정보를 지워 주세요.');
});

it('submits a trimmed recipient and reports the successful action', async () => {
  run.mockResolvedValue({ outcome: 'ok', data: { roundId } });
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient } = openSend();
  fireEvent.change(recipient, { target: { value: '  합성 검증팀  ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '보냄 기록' }));
  await waitFor(() => expect(report).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), expect.any(Object)));
  expect(run).toHaveBeenCalledWith({ roundId, recipient: '합성 검증팀' });
});
it('disables the form controls with an accessible explanation', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" disabledReason="차수 관리 권한이 없습니다." />);
  expect(screen.getByRole('button', { name: '보냄 기록' })).toBeDisabled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '보냄 기록' })).toHaveAccessibleDescription('차수 관리 권한이 없습니다.');
});
it('passes file results, first failures and summary rows to the XLSX writer', async () => {
  xlsx.mockRejectedValue(new Error('stop before saving'));
  await expect(exportWorkspaceResults(1, ['파일', '결과', '첫 실패'], [['합성.gz', '실패', 'SYN-01 · 2']], [['검수 의견', '합성 검수']], 'ko', new AbortController().signal)).rejects.toThrow('stop before saving');
  expect(xlsx).toHaveBeenCalledWith(['파일', '결과', '첫 실패'], [['합성.gz', '실패', 'SYN-01 · 2']], [['검수 의견', '합성 검수']], 'ko');
});

function openSend() {
  const trigger = screen.getByRole('button', { name: '보냄 기록' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: '보냄 기록' });
  return { trigger, dialog, recipient: within(dialog).getByRole('textbox', { name: '받는 사람' }) };
}

it('focuses the recipient on open', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  expect(openSend().recipient).toHaveFocus();
});

it.each(['Escape', 'cancel'] as const)('returns focus to the trigger after %s', async exit => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { trigger, dialog, recipient } = openSend();
  if (exit === 'Escape') fireEvent.keyDown(recipient, { key: 'Escape' });
  else fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(dialog).not.toBeInTheDocument();
});

it('keeps the draft and field error when Escape closes the popover', async () => {
  run.mockResolvedValueOnce({ outcome: 'invalid', fieldErrors: [{ path: ['recipient'], code: 'secret_detected' }] });
  report.mockImplementationOnce((_outcome, spec) => spec.onError());
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient } = openSend();
  fireEvent.change(recipient, { target: { value: '합성 검증팀' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '보냄 기록' }));
  await within(dialog).findByRole('alert');
  fireEvent.keyDown(recipient, { key: 'Escape' });
  expect(dialog).not.toBeInTheDocument();
  const reopened = openSend();
  expect(reopened.recipient).toHaveValue('합성 검증팀');
  expect(reopened.recipient).toHaveAccessibleDescription('받는 사람에서 민감한 정보를 지워 주세요.');
});

it('reports a failure that arrives after close and preserves its retry', async () => {
  const retry = vi.fn().mockResolvedValue({ outcome: 'ok', data: { roundId } });
  let settle!: (result: unknown) => void;
  run.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  report.mockImplementationOnce((_outcome, spec) => spec.onError());
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { dialog, recipient } = openSend();
  fireEvent.change(recipient, { target: { value: '합성 검증팀' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '보냄 기록' }));
  fireEvent.keyDown(recipient, { key: 'Escape' });
  settle({ outcome: 'unknown', fieldErrors: [], retry });
  await waitFor(() => expect(report).toHaveBeenCalledWith({ ok: false, reason: 'unavailable' }, expect.any(Object)));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const alert = await screen.findByRole('alert');
  expect(alert).toBeVisible();
  expect(alert).toHaveTextContent('처리 결과를 확인하지 못했습니다.');
  const reopened = openSend();
  expect(reopened.recipient).toHaveValue('합성 검증팀');
  fireEvent.click(within(reopened.dialog).getByRole('button', { name: '같은 요청 다시 확인' }));
  expect(retry).toHaveBeenCalledOnce();
});

it('shows a disabled reason while the popover is closed', () => {
  const reason = '차수 관리 권한이 없습니다.';
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" disabledReason={reason} />);
  expect(screen.getByRole('button', { name: '보냄 기록' })).toHaveAccessibleDescription(reason);
  expect(screen.getByText(reason)).toBeVisible();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

it('closes on success and restores focus', async () => {
  run.mockResolvedValueOnce({ outcome: 'ok', data: { roundId } });
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const { trigger, dialog, recipient } = openSend();
  fireEvent.change(recipient, { target: { value: '합성 검증팀' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '보냄 기록' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(dialog).not.toBeInTheDocument();
});

it('keeps a typed recipient when clicking outside', async () => {
  const user = userEvent.setup();
  render(<><button type="button">작업 공간</button><WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" /></>);
  const trigger = screen.getByRole('button', { name: '보냄 기록' });
  await user.click(trigger);
  const recipient = screen.getByRole('textbox', { name: '받는 사람' });
  await user.type(recipient, '합성 검증팀');
  await user.click(screen.getByRole('button', { name: '작업 공간' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(trigger);
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveValue('합성 검증팀');
});

it('returns focus when the receipt read finishes after the send form is suspended', async () => {
  let settle!: (result: unknown) => void;
  run.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  const form = (suspended: boolean) => <WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" suspended={suspended} />;
  const view = render(form(false));
  const { dialog, recipient } = openSend();
  fireEvent.change(recipient, { target: { value: '합성 검증팀' } });
  const submit = within(dialog).getByRole('button', { name: '보냄 기록' });
  submit.focus();
  fireEvent.click(submit);
  view.rerender(form(true));
  settle({ outcome: 'ok', data: { roundId } });
  await waitFor(() => expect(report).toHaveBeenCalled());
  view.rerender(form(false));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: '보냄 기록' })).toHaveFocus());
});

it.each(['Cancel', 'Escape', 'outside focus then blur', 'stage navigation'] as const)(
  'restores focus after a held Send dismiss only while its interaction is current (%s)',
  async interaction => {
    const user = userEvent.setup();
    const form = ({ suspended, active = true }: { suspended: boolean; active?: boolean }) => <>
      <button type="button">작업 공간</button>
      <WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" suspended={suspended} active={active} />
    </>;
    const view = render(form({ suspended: false }));
    const { dialog, recipient } = openSend();
    fireEvent.change(recipient, { target: { value: '합성 검증팀' } });
    view.rerender(form({ suspended: true }));
    expect(recipient).toHaveFocus();
    if (interaction === 'Escape') await user.keyboard('{Escape}');
    else await user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(dialog).not.toBeInTheDocument();
    if (interaction === 'outside focus then blur') {
      const outside = screen.getByRole('button', { name: '작업 공간' });
      outside.focus();
      expect(outside).toHaveFocus();
      outside.blur();
    }
    if (interaction === 'stage navigation') view.rerender(form({ suspended: true, active: false }));
    expect(document.body).toHaveFocus();
    view.rerender(form({ suspended: false }));
    const trigger = screen.getByRole('button', { name: '보냄 기록' });
    const expected = interaction === 'Cancel' || interaction === 'Escape' ? trigger : document.body;
    await waitFor(() => expect(expected).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(trigger);
    expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveValue('합성 검증팀');
  },
);


it.each(['hold', 'move'])('preserves Send dismissal recovery only while outside focus is a %s', async kind => {
  const outside = document.body.appendChild(document.createElement('button'));
  const remove = setLastFocusHolder(() => outside);
  const form = (suspended: boolean) => <WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" suspended={suspended} />;
  try {
    const view = render(form(false));
    const { dialog, recipient } = openSend();
    view.rerender(form(true));
    expect(recipient).toHaveFocus();
    // jsdom does not dispatch the blur when React removes the dialog.
    act(() => {
      fireEvent.keyDown(dialog, { key: 'Escape' });
      fireEvent.blur(recipient);
    });
    expect(dialog).not.toBeInTheDocument();
    if (kind === 'hold') await waitFor(() => expect(outside).toHaveFocus());
    else outside.focus();
    view.rerender(form(false));
    expect(kind === 'hold' ? screen.getByRole('button', { name: '보냄 기록' }) : outside).toHaveFocus();
  } finally { remove(); outside.remove(); }
});
