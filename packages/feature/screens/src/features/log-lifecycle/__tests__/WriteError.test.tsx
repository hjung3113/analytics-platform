import { useState } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { ScreenProps, WriteResult } from '../contracts';
import { LifecycleForm } from '../forms';
import { WriteError } from '../presentation';
import { fakeUi } from './presentation';

afterEach(cleanup);

describe('WriteError for an open Round', () => {
  it.each([
    { field: 'toStage', text: 'Stage: The open Round’s Gate controls this move.' },
    { field: 'projectId', text: 'Input: An open Round already exists.' },
    {
      field: 'toStage',
      labels: {
        fields: { toStage: { en: 'Next stage', ko: '다음 단계' } },
        reasons: { open_round_exists: { en: 'See the current Round.', ko: '현재 차수를 확인해 주세요.' } },
      },
      text: 'Next stage: See the current Round.',
    },
  ])('shows $text', ({ field, labels, text }) => {
    render(<MenuQueryHost lang="en">
      <WriteError labels={labels} result={{
        outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: [field], code: 'open_round_exists' }],
      }} />
    </MenuQueryHost>);
    expect(within(screen.getByRole('alert')).getByText(text)).toBeVisible();
  });
});

describe('WriteError retry focus through LifecycleForm (#4819)', () => {
  it('keeps retry button mounted with aria-disabled while pending and closes on success', async () => {
    let resolveRetry!: (result: WriteResult) => void;
    const retrySpy = vi.fn();
    const onClose = vi.fn();
    function Harness() {
      const [pending, setPending] = useState(false);
      const runRetry = () => {
        retrySpy();
        setPending(true);
        return new Promise<WriteResult>(resolve => {
          resolveRetry = value => { setPending(false); resolve(value); };
        });
      };
      const props: ScreenProps = {
        ui: fakeUi(),
        state: {},
        setState: vi.fn(),
        actorId: 'actor',
        canProject: true,
        canRound: true,
        setSelection: vi.fn(),
        api: {
          useRead: () => ({ status: 'done', data: null, retry: vi.fn() }),
          useAction: () => ({
            pending,
            run: async () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry: runRetry }),
          }),
        },
      };
      return <MenuQueryHost lang="ko">
        <LifecycleForm {...props} name="roundClose" title="차수 마감" initial={{ id: 'round-1' }} onClose={onClose} />
      </MenuQueryHost>;
    }

    render(<Harness />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '차수 마감' }));

    const retryButton = await screen.findByRole('button', { name: '같은 요청 다시 확인' });
    retryButton.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('alert')).toBeVisible();
    expect(retryButton).toBeInTheDocument();
    expect(document.activeElement).toBe(retryButton);
    expect(retryButton).toHaveAttribute('aria-disabled', 'true');
    expect(retryButton).not.toBeDisabled();
    await user.click(retryButton);
    expect(retrySpy).toHaveBeenCalledTimes(1);

    resolveRetry({ outcome: 'ok', data: null, version: '2', fieldErrors: [] });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('blocks retry on mouse click, Enter, and Space while retryDisabled is true (#4819-R)', async () => {
    const onRetry = vi.fn();
    render(
      <MenuQueryHost lang="ko">
        <WriteError
          result={{ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry: vi.fn() }}
          retryDisabled
          onRetry={onRetry}
        />
      </MenuQueryHost>,
    );
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: '같은 요청 다시 확인' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    button.focus();
    await user.click(button);
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onRetry).not.toHaveBeenCalled();
  });
});
