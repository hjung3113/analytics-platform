// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { PlatformColumn } from '@ap/components';
import { I18nProvider, useI18n } from '@ap/kernel';
import type { HwTimeTableRow } from '../../../endpoints';
import { useRawTableColumns } from '../RawTablePanel';
import { seriesColumnId } from '../tableData';

afterEach(cleanup);

// A half in the third decimal is stored just below or above it in binary, so another rounding rule gives another last digit (#4570).
it.each(['ko', 'en'] as const)('exports the number the cell shows, as a number (%s)', lang => {
  const { result } = renderHook(() => ({ ...useI18n(), columns: useRawTableColumns(0, null, ['Chuck']) }), { wrapper: I18nProvider });
  act(() => result.current.setLang(lang));
  expect(result.current.lang).toBe(lang);
  const read = (id: string, value: number) => {
    const row: HwTimeTableRow = { id: 'PHOTO0103', equipmentId: 'PHOTO0103', values: { Chuck: value }, total: value };
    const column = result.current.columns.find(item => item.id === id) as PlatformColumn<HwTimeTableRow>;
    const { container, unmount } = render(<>{column.cell!(row)}</>);
    const shown = container.textContent;
    unmount();
    return { shown, file: column.exportValue!(row) };
  };
  for (const id of [seriesColumnId('Chuck'), 'total']) {
    expect([104.395, 1234.565, -1234.565, 0, -0.001].map(value => read(id, value))).toEqual([
      { shown: '104.40', file: 104.4 },
      { shown: '1,234.57', file: 1234.57 },
      { shown: '-1,234.57', file: -1234.57 },
      { shown: '0.00', file: 0 },
      { shown: '-0.00', file: 0 },
    ]);
  }
});
