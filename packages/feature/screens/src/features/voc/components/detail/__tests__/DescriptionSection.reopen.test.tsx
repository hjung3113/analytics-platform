// Each opening of «설명 수정» is one editing session over the record as it is read then (#5131).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  RichContentRenderer: () => null,
  RichEditor: () => null,
}));

const mutate = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useVocEditDescriptionMutation', () => ({
  useVocEditDescriptionMutation: () => ({ mutate, reset: vi.fn(), isPending: false, error: null }),
}));

import { makeQueryWrapper } from '../../../../../test/query-wrapper';
import { DescriptionSection } from '../DescriptionSection';
import { DETAIL_ENVELOPE } from './_fixtures';

const BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '내용' }] }] };
const FIRST = { ...DETAIL_ENVELOPE, description_rich_content: BODY, title: '처음 제목', updated_at: '2026-05-01T00:00:00Z' };
const SECOND = { ...FIRST, title: '바뀐 제목', updated_at: '2026-05-02T00:00:00Z' };

it.each(['save', 'close'] as const)('fills the next opening from the newer read after a %s, and can put the former title back', async (end) => {
  mutate.mockReset();
  mutate.mockImplementation((_request: unknown, options: { onSuccess: () => void }) => { options.onSuccess(); });
  const user = userEvent.setup();
  const { rerender } = render(<DescriptionSection voc={FIRST} isReporterOnOwnVoc={true} />, { wrapper: makeQueryWrapper() });
  const open = async () => {
    await user.click(screen.getByRole('button', { name: '설명 수정' }));
    return screen.findByRole('textbox', { name: /제목/ });
  };
  const retitle = async (title: string) => {
    const field = screen.getByRole('textbox', { name: /제목/ });
    await user.clear(field);
    await user.type(field, title);
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
  };

  expect(await open()).toHaveValue(FIRST.title);
  if (end === 'save') await retitle(SECOND.title);
  else await user.keyboard('{Escape}');
  expect(screen.queryByRole('textbox', { name: /제목/ })).not.toBeInTheDocument();

  rerender(<DescriptionSection voc={SECOND} isReporterOnOwnVoc={true} />);
  expect(await open()).toHaveValue(SECOND.title);
  await retitle(FIRST.title);

  expect(mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({ ifMatch: SECOND.updated_at, body: expect.objectContaining({ title: FIRST.title }) }),
    expect.anything(),
  );
});
