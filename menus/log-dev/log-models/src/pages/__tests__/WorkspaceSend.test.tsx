// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceSendForm, exportWorkspaceResults } from '../WorkspaceSend';

const { run, report, xlsx } = vi.hoisted(() => ({ run: vi.fn(), report: vi.fn(), xlsx: vi.fn() }));
vi.mock('@ap/components', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/components')>(), useActionOutcome: () => ({ report }), toXlsx: xlsx,
}));
vi.mock('@ap/kernel', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/kernel')>(),
  useI18n: () => ({ tx: (text: { ko: string }) => text.ko, lang: 'ko' }),
  useMenuAction: () => ({ run, ready: true, pending: false }),
}));

const roundId = '14470000-0000-4000-8000-000000000393';
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('keeps the recipient and send action together above the validation message', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const field = screen.getByRole('textbox', { name: '받는 사람' });
  const button = screen.getByRole('button', { name: '보냄 기록' });
  const row = field.parentElement?.parentElement;
  expect(row).toHaveClass('flex', 'items-center');
  expect(row).toContainElement(button);
  expect(field).toHaveClass('h-10');
  expect(button).toHaveClass('h-10');

  fireEvent.click(button);
  expect(row).not.toContainElement(screen.getByText('받는 사람을 입력하세요.'));
});

it('shows a field error for an empty recipient before sending', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  fireEvent.click(screen.getByRole('button', { name: '보냄 기록' }));
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveAccessibleDescription('받는 사람을 입력하세요.');
  expect(run).not.toHaveBeenCalled();
});
it('marks the field required and focuses its inline validation error', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const submit = screen.getByRole('button', { name: '보냄 기록' });
  submit.focus();
  fireEvent.click(submit);
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveFocus();
  expect(screen.getByText('*')).toBeVisible();
  expect(screen.getByText('받는 사람을 입력하세요.')).not.toHaveAttribute('role');
});

it('focuses the recipient when the server rejects the field', async () => {
  run.mockResolvedValueOnce({ outcome: 'invalid', fieldErrors: [{ path: ['recipient'], code: 'secret_detected' }] });
  report.mockImplementationOnce((_outcome, spec) => spec.onError());
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  const field = screen.getByRole('textbox', { name: '받는 사람' });
  fireEvent.change(field, { target: { value: '합성 검증팀' } });
  const submit = screen.getByRole('button', { name: '보냄 기록' });
  submit.focus();
  fireEvent.click(submit);
  await waitFor(() => expect(field).toHaveFocus());
  expect(screen.getByRole('alert')).toHaveTextContent('받는 사람에서 민감한 정보를 지워 주세요.');
});

it('submits a trimmed recipient and reports the successful action', async () => {
  run.mockResolvedValue({ outcome: 'ok', data: { roundId } });
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" />);
  fireEvent.change(screen.getByRole('textbox', { name: '받는 사람' }), { target: { value: '  합성 검증팀  ' } });
  fireEvent.click(screen.getByRole('button', { name: '보냄 기록' }));
  await waitFor(() => expect(report).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), expect.any(Object)));
  expect(run).toHaveBeenCalledWith({ roundId, recipient: '합성 검증팀' });
});
it('disables the form controls with an accessible explanation', () => {
  render(<WorkspaceSendForm roundId={roundId} sentLabel="보냄" submitLabel="보냄 기록" disabledReason="차수 관리 권한이 없습니다." />);
  expect(screen.getByRole('button', { name: '보냄 기록' })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '보냄 기록' })).toHaveAccessibleDescription('차수 관리 권한이 없습니다.');
});
it('passes file results, first failures and summary rows to the XLSX writer', async () => {
  xlsx.mockRejectedValue(new Error('stop before saving'));
  await expect(exportWorkspaceResults(1, ['파일', '결과', '첫 실패'], [['합성.gz', '실패', 'SYN-01 · 2']], [['검수 의견', '합성 검수']], 'ko', new AbortController().signal)).rejects.toThrow('stop before saving');
  expect(xlsx).toHaveBeenCalledWith(['파일', '결과', '첫 실패'], [['합성.gz', '실패', 'SYN-01 · 2']], [['검수 의견', '합성 검수']], 'ko');
});
