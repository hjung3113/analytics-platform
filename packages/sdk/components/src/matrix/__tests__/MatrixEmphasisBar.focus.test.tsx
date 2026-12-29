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

it.each([0, 1])('focuses the surviving chip after removing occurrence %s of the same rule', async removed => {
  const rule: MatrixEmphasisRule = { row: 'a', match: { kind: 'values', values: ['1'] } };
  function RepeatedRules() {
    const [rules, setRules] = useState([rule, rule]);
    return <I18nProvider><MatrixEmphasisBar emphasis={rules} onEmphasisChange={setRules}
      onlyMatchingColumns={false} onOnlyMatchingColumnsChange={() => {}} rowLabel={id => id.toUpperCase()} /></I18nProvider>;
  }
  render(<RepeatedRules />);
  const target = screen.getAllByRole('button', { name: 'A 강조 지우기' })[removed]!;
  target.focus();
  await act(async () => { fireEvent.click(target); });
  expect(screen.getByRole('button', { name: 'A 강조 지우기' })).toHaveFocus();
});
