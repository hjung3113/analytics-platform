import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { MatrixEmphasisRule } from '@ap/contracts';
import { I18nProvider } from '@ap/kernel';
import { MatrixEmphasisBar } from '../MatrixEmphasisBar';

afterEach(cleanup);

function Harness() {
  const [rules, setRules] = useState<MatrixEmphasisRule[]>([
    { row: 'a', match: { kind: 'values', values: ['1'] } },
    { row: 'b', match: { kind: 'values', values: ['2'] } },
    { row: 'c', match: { kind: 'values', values: ['3'] } },
  ]);
  return (
    <I18nProvider>
      <MatrixEmphasisBar
        emphasis={rules}
        onEmphasisChange={setRules}
        onlyMatchingColumns={false}
        onOnlyMatchingColumnsChange={() => {}}
        rowLabel={id => id.toUpperCase()}
      />
    </I18nProvider>
  );
}

describe('MatrixEmphasisBar row focus (#5063)', () => {
  it('moves focus to the next chip and then previous chip when removing emphasis rules', async () => {
    render(<Harness />);
    const mid = screen.getByRole('button', { name: 'B 강조 지우기' });
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'C 강조 지우기' }));

    const last = screen.getByRole('button', { name: 'C 강조 지우기' });
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'A 강조 지우기' }));
  });
});

it('focuses the next chip after removing the first of two distinct rules for one row', async () => {
  function InterleavedRules() {
    const [rules, setRules] = useState<MatrixEmphasisRule[]>([
      { row: 'a', match: { kind: 'values', values: ['1'] } },
      { row: 'b', match: { kind: 'values', values: ['2'] } },
      { row: 'a', match: { kind: 'values', values: ['3'] } },
    ]);
    return <I18nProvider><MatrixEmphasisBar emphasis={rules} onEmphasisChange={setRules}
      onlyMatchingColumns={false} onOnlyMatchingColumnsChange={() => {}} rowLabel={id => id.toUpperCase()} /></I18nProvider>;
  }
  render(<InterleavedRules />);
  const [first] = screen.getAllByRole('button', { name: 'A 강조 지우기' });
  first!.focus();
  await act(async () => { fireEvent.click(first!); });
  expect(screen.getByRole('button', { name: 'B 강조 지우기' })).toHaveFocus();
  expect(screen.getAllByRole('button', { name: 'A 강조 지우기' })).toHaveLength(1);
});
