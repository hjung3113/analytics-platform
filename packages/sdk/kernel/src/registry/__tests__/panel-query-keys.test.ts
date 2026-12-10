import { expect, it } from 'vitest';
import { menuPermission, type PanelDeclaration } from '@ap/contracts';
import { testMenu } from '../../testing';
import { comparePanelQueryKeys, registerPanels } from '../panels';

const title = { ko: '제목', en: 'Title' };
function panel(id: string, queryInputs: PanelDeclaration['queryInputs']): PanelDeclaration {
  return {
    id, title, queryInputs, displayInputs: {}, outputs: [], grain: 'matrix',
    endpoints: [{ id: 'fixture.matrix', menuId: 'home', permission: menuPermission('fixture:view') }],
  };
}
function registered(...panels: PanelDeclaration[]) {
  return registerPanels(testMenu({ panels, pageKeys: ['module', 'motion'] }), [], message => { throw new Error(message); });
}

it('compares shared endpoint query keys even when a panel adds a key on a different axis', () => {
  const panels = registered(panel('heatmap', { context: ['time'], page: [{ key: 'module' }] }),
    panel('donut', { context: ['time', 'selection'], page: [{ key: 'motion' }] }));
  expect(comparePanelQueryKeys(panels)).toEqual([{
    menuId: 'home', endpoint: 'fixture.matrix', panel: 'donut', reference: 'heatmap',
    extra: ['context:selection', 'page:motion'], missing: ['page:module'],
  }]);
});

it('treats order and availability requirements as independent of query key membership', () => {
  const panels = registered(panel('heatmap', { context: ['time', 'selection'], page: [{ key: 'module', required: true }] }),
    panel('donut', { context: ['selection', 'time'], page: [{ key: 'module' }] }));
  expect(comparePanelQueryKeys(panels)).toEqual([]);
});
