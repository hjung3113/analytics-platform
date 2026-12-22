/** The three menus the ability suite runs on. A subject is declarations, mock data and names; it holds no test steps. */
import { ListTree } from 'lucide-react';
import { groupId, spaceId, type SpaceDef } from '@ap/contracts';
import type { PlatformMenuEntry } from '@ap/kernel';
import type { AnyMockEndpoint } from '@ap/mock-server';
import { declarations as appDeclarations, PERMISSIONS } from '../../../menus';
import { MOCK_ENDPOINTS } from '../../mock-assembly';
import { intervalStepsMenu } from './menus/intervalSteps';
import { intervalStepsMock } from './menus/intervalStepsData';
import { sharedResourceMenu } from './menus/sharedResource';
import { sharedResourceMock } from './menus/sharedResourceData';
import type { Subject } from './subject';

function testDeclarations(menu: PlatformMenuEntry, endpoints: readonly AnyMockEndpoint[]): Subject['declarations'] {
  const space: SpaceDef = { id: spaceId('samples'), label: { ko: '견본', en: 'Samples' }, description: { ko: '시험용 메뉴', en: 'Test menus' }, homeMenuId: menu.id };
  return {
    spaces: [space], groups: [{ id: groupId('samples'), label: { ko: '견본', en: 'Samples' }, icon: ListTree, space: space.id }],
    menus: [menu], permissions: PERMISSIONS, endpoints: endpoints.map(({ spec }) => ({ id: spec.id, menuId: spec.menuId })),
  };
}

const HW = 'v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-22T09:00:00&moduleType=PM';
const HW_MODULE = `${HW}&drillMotion=Pump&drillModule=PM1`;
export const hwTime: Subject = {
  name: 'HW Time', menuId: 'hw-time', path: '/mars/hw-time', endpoints: MOCK_ENDPOINTS, declarations: appDeclarations,
  // Its measures are server averages with a run count, so they cannot be added up.
  data: ['time', 'two-bases', 'row-identity', 'checkable-values', 'ratio-parts'],
  names: {
    unasked: { at: 'v=1&scopeId=MEM', asks: /조회할 설비나 그룹을 선택하세요/ },
    start: HW,
    badValue: { at: `${HW}&module=NOPE`, text: 'NOPE' },
    check: { at: `${HW}&drillMotion=Pump`, value: 'PM2', watch: 'current', seen: 'PM2' },
    mark: { at: HW_MODULE, panel: 'current', tab: '현재 단계', series: 'Pump', value: 'ETCH0123', index: 1, follower: 'motion-equipment', other: { value: 'ETCH0125', index: 2 } },
    range: { at: HW_MODULE, panel: 'default-trend', follower: 'motion-equipment', days: [[0, 0], [1, 1]] },
    ratio: { row: 'ETCH0123', count: '건수', average: '평균 (초)' },
    drill: { at: HW, panel: 'current', series: 'Pump', value: 'ETCH0122 · PM1', index: 0, basis: 'Motion', path: 'Motion: Pump', otherBasis: '일별', otherPath: 'Motion: Pump · 일별' },
    table: { at: `${HW_MODULE}&pins=table`, panel: 'table', column: '합계 (초)' },
    rows: { at: HW_MODULE, panel: 'motion-equipment' },
    arrange: { at: `${HW_MODULE}&pins=table`, panel: 'motion-equipment', title: '설비 목록' },
    explain: { at: `${HW_MODULE}&pins=table`, title: '원본 표' },
    order: { at: HW, panel: 'current', choice: '합 큰 순' },
    mainEndpoint: 'hwTime.matrix',
    trust: { at: HW_MODULE, opens: '회차 원본 보기' },
  },
};

const SAMPLE = 'v=1&scopeId=MEM&from=2030-01-01T00:00:00&to=2030-01-08T00:00:00';
export const intervalSteps: Subject = {
  name: 'interval-steps', menuId: intervalStepsMenu.id, path: '/interval-steps', endpoints: intervalStepsMock, declarations: testDeclarations(intervalStepsMenu, intervalStepsMock),
  data: ['time', 'two-bases', 'row-identity', 'checkable-values', 'additive-measure', 'ratio-parts'],
  names: {
    unasked: { at: 'v=1&scopeId=MEM', asks: /시작일/ },
    start: SAMPLE,
    badValue: { at: `${SAMPLE}&run=NOPE`, text: 'NOPE' },
    check: { at: SAMPLE, opens: '페이지 조건', value: 'R-000001', watch: 'runs', seen: 'R-000001' },
    mark: { at: SAMPLE, panel: 'bySubject', series: 'value', value: 'S-0002', index: 1, follower: 'runs', other: { value: 'S-0003', index: 2 } },
    range: { at: SAMPLE, panel: 'byDay', follower: 'perUnit', days: [[0, 1], [2, 5]] },
    ratio: { row: 'S-0001', count: '끝난 수량', average: '개당 시간' },
    drill: { at: SAMPLE, panel: 'bySubject', series: 'value', value: 'S-0001', index: 0, basis: '대상', path: '대상: S-0001', otherBasis: '날짜', otherPath: '대상: S-0001 · 날짜' },
    table: { at: SAMPLE, panel: 'runs', column: '수량' },
    rows: { at: SAMPLE, panel: 'runs' },
    arrange: { at: SAMPLE, panel: 'perUnit', title: '개당 시간' },
    explain: { at: SAMPLE, title: '개당 시간' },
    order: { at: SAMPLE, panel: 'bySubject', choice: '합 큰 순' },
    mainEndpoint: 'intervalSteps.bySubject',
    trust: { at: SAMPLE },
  },
};
export const sharedResource: Subject = {
  name: 'shared-resource', menuId: sharedResourceMenu.id, path: '/shared-resource', endpoints: sharedResourceMock, declarations: testDeclarations(sharedResourceMenu, sharedResourceMock),
  // The dataset has counts only: no numerator and denominator.
  data: ['time', 'two-bases', 'row-identity', 'checkable-values', 'additive-measure'],
  names: {
    unasked: { at: 'v=1&scopeId=MEM', asks: /시작일/ },
    start: SAMPLE,
    badValue: { at: `${SAMPLE}&object=NOPE`, text: 'NOPE' },
    check: { at: SAMPLE, opens: '페이지 조건', value: 'O-0001', watch: 'events', seen: 'E-000004' },
    mark: { at: SAMPLE, panel: 'byResource', series: 'value', value: 'Q-02', index: 1, follower: 'events', other: { value: 'Q-01', index: 0 } },
    range: { at: SAMPLE, panel: 'byDay', follower: 'events', days: [[0, 1], [2, 5]] },
    drill: { at: SAMPLE, panel: 'byResource', series: 'value', value: 'Q-01', index: 0, basis: '자원', path: '자원: Q-01', otherBasis: '날짜', otherPath: '자원: Q-01 · 날짜' },
    table: { at: SAMPLE, panel: 'events', column: '시작' },
    rows: { at: SAMPLE, panel: 'events' },
    arrange: { at: SAMPLE, panel: 'events', title: '사용 목록' },
    explain: { at: SAMPLE, title: '사용 목록' },
    order: { at: SAMPLE, panel: 'byResource', choice: '합 큰 순' },
    mainEndpoint: 'sharedResource.byResource',
    trust: { at: SAMPLE },
  },
};
