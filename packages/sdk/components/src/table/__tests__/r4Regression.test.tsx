import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { addDays } from '../columnFilters';
import { snapGroupPan } from '../columnGroupPan';
import { effectiveOrder, moveWithinGroup } from '../columnOrder';
import { uniformBadgeColumns } from '../columnPresentation';
import { FilterEditorForm } from '../filterEditor';
import type { ResolvedFilterField } from '../filterFields';
import type { PlatformColumn } from '../PlatformDataTable';

afterEach(() => { cleanup(); });

describe('review round 4 table regressions', () => {
  it('C1: snaps exact mid-ties to the first stop rather than the last', () => {
    expect(snapGroupPan(50, [100, 100], 100)).toBe(0);
  });

  it('C2: opens FilterEditorForm even when spec.ops is empty', () => {
    const field: ResolvedFilterField = {
      id: 'name',
      label: 'Name',
      spec: { kind: 'text', ops: [] },
      pinned: false,
      pinRank: Infinity,
      origin: 'column',
    };
    render(
      <I18nProvider>
        <FilterEditorForm field={field} active={undefined} lang="en" onApply={vi.fn()} titleId="t" />
      </I18nProvider>,
    );
    expect(screen.getByRole('textbox', { name: '값' })).toBeInTheDocument();
  });

  it('C5: uniformBadgeColumns passes undefined rows to consumer value accessors', () => {
    const columns: PlatformColumn<undefined>[] = [
      { id: 'status', header: 'Status', cellKind: 'badge', value: () => 'Ready' },
    ];
    expect(uniformBadgeColumns(columns, [undefined], [], { complete: true })).toEqual(new Set(['status']));
  });

  it('C5: uniformBadgeColumns does not read rows[0] when there are no badge columns', () => {
    let reads = 0;
    const rows = new Array<{ name: string }>(1);
    Object.defineProperty(rows, 0, {
      get() {
        reads += 1;
        return { name: 'Alpha' };
      },
      enumerable: true,
    });
    const columns: PlatformColumn<{ name: string }>[] = [
      { id: 'name', header: 'Name', cellKind: 'text' },
    ];
    expect(uniformBadgeColumns(columns, rows, [], { complete: true })).toEqual(new Set());
    expect(reads).toBe(0);
  });

  it('C10: addDays preserves RangeError on incomplete YYYY-MM input', () => {
    expect(() => addDays('2026-12', 1)).toThrow(RangeError);
  });

  it('C10: effectiveOrder skips sparse undefined predecessors', () => {
    const declared = new Array<string>(2);
    declared[1] = 'b';
    expect(effectiveOrder(declared, [])).toEqual(['b']);
  });

  it('C10: effectiveOrder matches sparse undefined predecessors present in saved', () => {
    const declared = new Array<string>(3);
    declared[0] = 'a';
    declared[2] = 'b';
    const saved = new Array<string>(2);
    saved[1] = 'a';
    expect(effectiveOrder(declared, saved)).toEqual([undefined, 'b', 'a']);
  });

  it('C10: moveWithinGroup returns undefined for extra duplicate slots instead of throwing', () => {
    expect(moveWithinGroup(['a', 'a'], ['a'], 'a', 0)).toEqual(['a', undefined]);
  });
});
