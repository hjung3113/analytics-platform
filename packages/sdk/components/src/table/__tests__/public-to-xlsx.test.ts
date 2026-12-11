import { expect, it } from 'vitest';
import * as components from '../../index';

it('exports the XLSX serializer from the public package entry', async () => {
  const headers: components.ExportHeaders = ['결과'];
  const workbook = await components.toXlsx(headers, [['통과']], []);
  expect(workbook.size).toBeGreaterThan(0);
  expect(workbook.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});
