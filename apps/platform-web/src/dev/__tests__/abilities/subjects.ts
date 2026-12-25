/** The three menus the ability suite runs on. A subject is declarations, mock data, names and expected values; it holds no test steps. */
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
import { hwTruth, intervalTruth, resourceTruth } from './truth';

function testDeclarations(menu: PlatformMenuEntry, endpoints: readonly AnyMockEndpoint[]): Subject['declarations'] {
  const space: SpaceDef = { id: spaceId('samples'), label: { ko: '견본', en: 'Samples' }, description: { ko: '시험용 메뉴', en: 'Test menus' }, homeMenuId: menu.id };
  return {
    spaces: [space], groups: [{ id: groupId('samples'), label: { ko: '견본', en: 'Samples' }, icon: ListTree, space: space.id }],
    menus: [menu], permissions: PERMISSIONS, endpoints: endpoints.map(({ spec }) => ({ id: spec.id, menuId: spec.menuId })),
  };
}

/** The screen shows a moment in the reader's time zone, so the expected words follow the zone the test runs in. */
function shown(moment: string): string {
  const at = new Date(moment);
  const two = (part: number) => String(part).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

const HW = 'v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-22T09:00:00&moduleType=PM';
const HW_MODULE = `${HW}&drillMotion=Pump&drillModule=PM1`;
export const hwTime: Subject = {
  name: 'HW Time', menuId: 'hw-time', path: '/mars/hw-time', endpoints: MOCK_ENDPOINTS, declarations: appDeclarations, truth: hwTruth,
  // Its measures are server averages with a run count, so they cannot be added up.
  data: ['time', 'two-bases', 'row-identity', 'checkable-values', 'ratio-parts'],
  names: {
    unasked: { at: 'v=1&scopeId=MEM', asks: '조회할 설비나 그룹을 선택하세요' },
    main: { at: HW, endpoint: 'hwTime.matrix', panel: 'current' },
    // Applying a period closes its steps.
    period: { at: HW_MODULE, stays: HW.replace('&moduleType=PM', ''), days: ['2026-09-20', '2026-09-21'] },
    // Its module check is in the tree, not in the condition editor.
    badValue: { at: `${HW}&module=NOPE`, clean: HW, value: 'NOPE', ends: 'filtered', panel: 'tree', resets: '모두 보이기' },
    check: { at: `${HW}&drillMotion=Pump`, value: 'PM2' },
    mark: { at: HW_MODULE, panel: 'current', tab: '현재 단계', series: 'Pump', kind: '설비', value: 'ETCH0123', index: 1, other: { value: 'ETCH0125', index: 2 } },
    range: { at: HW_MODULE, panel: 'default-trend', days: [{ at: [0, 0], dates: ['2026-09-19', '2026-09-19'], says: '날짜 09-19 – 09-19' }, { at: [1, 1], dates: ['2026-09-20', '2026-09-20'], says: '날짜 09-20 – 09-20' }] },
    ratio: { panel: 'motion-equipment' },
    drill: { at: HW, panel: 'current', series: 'Pump', value: 'ETCH0122 · PM1', index: 0, says: '',
      basis: { choice: 'Motion', keys: 'drillMotion=Pump', path: 'Motion: Pump' }, other: { choice: '일별', keys: 'drillMotion=Pump&motionBasis=day', path: 'Motion: Pump · 일별' } },
    table: { at: `${HW_MODULE}&pins=table`, panel: 'table', column: '합계 (초)', id: 'EquipmentID' },
    rows: { at: HW_MODULE, panel: 'motion-equipment', row: 'ETCH0132' },
    arrange: { at: `${HW_MODULE}&pins=table`, title: '설비 목록', to: '구간 분포' },
    explain: { at: `${HW_MODULE}&pins=table`, panel: 'table', title: '원본 표' },
    view: { at: HW_MODULE, select: 'mark', elsewhere: `${HW.replace(/from=.*?&to=.*?&/, 'from=2026-09-20T00:00:00&to=2026-09-22T00:00:00&')}&drillMotion=Chuck&drillModule=PM2` },
    trust: { at: HW_MODULE, opens: '회차 원본 보기', says: { 갱신: shown('2026-09-26T00:02:00Z'), '데이터 기준': shown('2026-09-25T23:00:00Z'), 커버리지: '98.7%', 상태: '확정', 원천: 'mart.productivity_hourly' } },
    add: { title: '원본 표', panel: 'table' },
    compare: { title: '다른 설비와 비교', tab: 'ETCH0123 · PM1 · Pump' },
    held: '원본 표 · 선택 유지 중',
    make: { measure: 'Module 평균 동작시간', breakdown: '설비' },
    order: { at: HW, choice: '합 큰 순' },
  },
};

const SAMPLE = 'v=1&scopeId=MEM&from=2030-01-01T00:00:00&to=2030-01-08T00:00:00';
const SAMPLE_ELSEWHERE = 'v=1&scopeId=MEM&from=2030-01-02T00:00:00&to=2030-01-04T00:00:00';
const SAMPLE_DAYS: Subject['names']['range']['days'] = [{ at: [0, 1], dates: ['2030-01-01', '2030-01-02'], says: '날짜 2030-01-01 – 2030-01-02' }, { at: [2, 5], dates: ['2030-01-03', '2030-01-06'], says: '날짜 2030-01-03 – 2030-01-06' }];
/** Both samples declare the time the data reaches as unknown. */
const sampleTrust = (source: string) => ({ 갱신: shown('2030-01-08T00:00:00Z'), '데이터 기준': '—', 커버리지: '100.0%', 상태: '확정', 원천: source });
export const intervalSteps: Subject = {
  name: 'interval-steps', menuId: intervalStepsMenu.id, path: '/interval-steps', endpoints: intervalStepsMock, declarations: testDeclarations(intervalStepsMenu, intervalStepsMock), truth: intervalTruth,
  data: ['time', 'two-bases', 'row-identity', 'checkable-values', 'additive-measure', 'ratio-parts'],
  names: {
    unasked: { at: 'v=1&scopeId=MEM', asks: '선택한 기간이 아직 적용되지 않았습니다' },
    main: { at: SAMPLE, endpoint: 'intervalSteps.bySubject', panel: 'by-subject' },
    period: { at: SAMPLE, stays: SAMPLE, days: ['2030-01-02', '2030-01-03'] },
    badValue: { at: `${SAMPLE}&run=NOPE`, clean: SAMPLE, value: 'NOPE', ends: 'empty', opens: '페이지 조건', resets: '실행 지우기' },
    check: { at: SAMPLE, opens: '페이지 조건', value: 'R-000001' },
    mark: { at: SAMPLE, panel: 'by-subject', series: 'value', kind: '대상', value: 'S-0002', index: 1, other: { value: 'S-0003', index: 2 } },
    range: { at: SAMPLE, panel: 'by-day', days: SAMPLE_DAYS },
    ratio: { panel: 'per-unit' },
    drill: { at: SAMPLE, panel: 'by-subject', series: 'value', value: 'S-0001', index: 0, says: '대상 S-0001',
      basis: { choice: '대상', keys: 'subject=S-0001', path: '대상: S-0001' }, other: { choice: '날짜', keys: 'subject=S-0001&subjectBasis=day', path: '대상: S-0001 · 날짜' } },
    table: { at: SAMPLE, panel: 'runs', column: '수량', id: '실행' },
    rows: { at: SAMPLE, panel: 'runs', row: 'R-000002' },
    arrange: { at: SAMPLE, title: '개당 시간', to: '일별 수량' },
    explain: { at: SAMPLE, panel: 'per-unit', title: '개당 시간' },
    view: { at: `${SAMPLE}&subject=S-0001`, select: 'range', elsewhere: SAMPLE_ELSEWHERE },
    trust: { at: SAMPLE, says: sampleTrust('synthetic.interval_steps') },
    add: { title: '전체 실행', panel: 'all-runs' },
    make: { measure: '수량', breakdown: '대상' },
    order: { at: SAMPLE, choice: '수량 큰 순' },
  },
};
export const sharedResource: Subject = {
  name: 'shared-resource', menuId: sharedResourceMenu.id, path: '/shared-resource', endpoints: sharedResourceMock, declarations: testDeclarations(sharedResourceMenu, sharedResourceMock), truth: resourceTruth,
  // The dataset has counts only: no numerator and denominator.
  data: ['time', 'two-bases', 'row-identity', 'checkable-values', 'additive-measure'],
  names: {
    unasked: { at: 'v=1&scopeId=MEM', asks: '선택한 기간이 아직 적용되지 않았습니다' },
    main: { at: SAMPLE, endpoint: 'sharedResource.byResource', panel: 'by-resource' },
    period: { at: SAMPLE, stays: SAMPLE, days: ['2030-01-02', '2030-01-03'] },
    badValue: { at: `${SAMPLE}&object=NOPE`, clean: SAMPLE, value: 'NOPE', ends: 'empty', opens: '페이지 조건', resets: '물건 지우기' },
    check: { at: SAMPLE, opens: '페이지 조건', value: 'O-0001' },
    mark: { at: SAMPLE, panel: 'by-resource', series: 'value', kind: '자원', value: 'Q-02', index: 1, other: { value: 'Q-01', index: 0 } },
    range: { at: SAMPLE, panel: 'by-day', days: SAMPLE_DAYS },
    drill: { at: SAMPLE, panel: 'by-resource', series: 'value', value: 'Q-01', index: 0, says: '자원 Q-01',
      basis: { choice: '자원', keys: 'resource=Q-01', path: '자원: Q-01' }, other: { choice: '날짜', keys: 'resource=Q-01&resourceBasis=day', path: '자원: Q-01 · 날짜' } },
    table: { at: SAMPLE, panel: 'events', column: '시작', id: '사용' },
    rows: { at: SAMPLE, panel: 'events', row: 'E-000002' },
    arrange: { at: SAMPLE, title: '사용 목록', to: '일별 사용' },
    explain: { at: SAMPLE, panel: 'events', title: '사용 목록' },
    view: { at: `${SAMPLE}&resource=Q-01`, select: 'range', elsewhere: SAMPLE_ELSEWHERE },
    trust: { at: SAMPLE, says: sampleTrust('synthetic.shared_resource') },
    add: { title: '전체 사용', panel: 'all-uses' },
    make: { measure: '사용 건수', breakdown: '자원' },
    order: { at: SAMPLE, choice: '건수 많은 순' },
  },
};
