import { expect, it } from 'vitest';
import { importGridText, prepareModelPaste, previewImportCsv } from '../import/importModel';
import { modelSheetCases } from './importTemplate.cases';

it.each(modelSheetCases)('$label follows the model sheet contract in the paste grid and CSV preview', async ({ sheet, grid, preview }) => {
  const pasted = prepareModelPaste(sheet, { row: 0, column: 0 }, { rows: [], includeProcess: true });
  if (grid instanceof RegExp) {
    expect(pasted.kind).toBe('refused');
    if (pasted.kind === 'refused') expect(pasted.text.ko).toMatch(grid);
  } else {
    expect(pasted.kind).toBe('rows');
    if (pasted.kind === 'rows') {
      expect(pasted.grid.rows).toEqual(grid);
      const text = importGridText(pasted.grid.rows, pasted.grid.includeProcess);
      const header = grid[0]?.length === 3 ? '설비사명\t공정명\t모델명' : '설비사명\t모델명';
      expect(text).toBe(grid.length ? [header, ...grid.map(row => row.join('\t'))].join('\n') : '');
    }
  }

  const csv = await previewImportCsv(sheet.map(row => row.join(',')).join('\n'));
  expect(csv).toEqual(typeof preview === 'string' ? { kind: preview } : {
    kind: 'grid', grid: { rows: preview, includeProcess: preview[0]?.length === 3 },
  });
});
