import type { ThemeColorToken } from '@ap/ui/theme';

type Surface = 'drawer' | 'page';
export type DetailReadingState = 'initial' | 'held' | 'restored' | 'replaced';
export type DetailSample =
  | { kind: 'tabs'; mode: 'multi' | 'single' | 'mixed' | 'invalid' | 'missing' }
  | { kind: 'regions'; surface: Surface; width: 'compact' | 'wide'; omitted?: true; navigation?: true; chrome?: true }
  | { kind: 'reading'; surface: Surface; mode: DetailReadingState }
  | { kind: 'single-region'; mode: 'held' | 'terminal' | 'docked-drawer' };

type TestReference = { file: string; name: string };
type StateDescription = { label: string; expected: string; tokens: readonly ThemeColorToken[] };
export type DetailStateDesign = StateDescription & (
  | { sample: DetailSample; tests: readonly TestReference[] }
  | { reason: string; tests: readonly TestReference[] }
);

const unit = (file: string, name: string): TestReference => ({
  file: `packages/sdk/components/src/drawer/__tests__/DetailDrawer.${file}.test.tsx`, name,
});
const platform = (file: string, name: string): TestReference => ({
  file: `apps/platform-e2e/tests/${file}.spec.ts`, name,
});
const chromium = (name: string): TestReference => ({
  file: 'apps/platform-e2e/tests-storybook/detail-states.spec.ts', name,
});

const expansion = unit('expansion', 'preserves input/editor node identity, values, scroll and toggle focus; popup Escape precedes collapse and guarded close');
const returnToOpener = platform('contract-components', '권한 목록에서 키보드로 상세를 닫으면 같은 행의 보기로 돌아온다');
const pause = unit('pause', "S2: the slot reports closed, and the drawer's own transient UI (a popover) closes, though it is detached from its pane's scope");
const layoutTests = {
  drawer: chromium('drawer regions change with their own width'),
  page: chromium('page regions constrain the sticky properties column'),
};
const readingTests = {
  drawer: chromium('drawer reading hides and restores the last answer'),
  page: chromium('page reading hides and restores the last answer'),
};
const chromeTest = chromium('drawer expansion keeps the footer aligned with regions');
const singleRegionTest = chromium('single page detail regions hold, replace and conceal detail content');
const heldSurface = (name: string): TestReference => ({
  file: 'packages/sdk/components/src/drawer/__tests__/DetailRegions.heldSurface.test.tsx', name,
});

const seen = (label: string, expected: string, sample: DetailSample, tests: readonly TestReference[] = [], tokens: StateDescription['tokens'] = ['surface-detail']): DetailStateDesign =>
  ({ label, expected, tokens, sample, tests });
const linked = (label: string, expected: string, ...tests: TestReference[]): DetailStateDesign =>
  ({ label, expected, tokens: [], reason: '기존 동작 검증에서 확인한다.', tests });
const regions = (surface: Surface, width: 'compact' | 'wide', options: { omitted?: true; navigation?: true } = {}) =>
  ({ kind: 'regions', surface, width, ...options } as const);
const chrome = (width: 'compact' | 'wide') => ({ ...regions('drawer', width), chrome: true } as const);

const readingText = {
  initial: ['첫 조회', '아직 그린 답이 없을 때 대기 화면만 보인다.'],
  held: ['다시 읽는 중', '이전 답이 마운트된 채 가려지고 대기 화면이 보인다.'],
  restored: ['다시 읽기 완료', '새 답과 작성 중인 내용이 보이고 읽던 위치로 돌아간다.'],
  replaced: ['결과 대체', '이전 답이 사라지고 조회 실패 안내가 본문에 남는다.'],
} as const satisfies Record<DetailReadingState, readonly [string, string]>;

function reading(surface: Surface, mode: DetailReadingState) {
  const [label, expected] = readingText[mode];
  return seen(`${surface === 'drawer' ? '서랍' : '페이지'} · ${label}`, expected, { kind: 'reading', surface, mode },
    [readingTests[surface]], surface === 'page' ? ['surface-canvas'] : ['surface-detail']);
}

export const detailSharedMeanings = {
  selection: '탭을 고르면 선택 표시와 해당 본문이 함께 바뀐다.',
  focus: '서랍을 닫으면 가능한 경우 상세를 열었던 위치로 돌아간다.',
  valuePreservation: '다시 읽는 동안 작성 중인 내용과 읽던 위치를 보존한다.',
};

export const detailStates = {
  'drawer-multi-tab': seen('여러 탭', '선택한 탭의 본문을 표시한다.', { kind: 'tabs', mode: 'multi' }),
  'drawer-single-content': seen('단일 본문', '탭 줄 없이 상세 제목으로 이름 붙인 스크롤 영역을 표시한다.', { kind: 'tabs', mode: 'single' }),
  'drawer-mixed-tabs': seen('본문과 구역 탭', '일반 본문과 선언한 상세 구역을 탭으로 전환한다.', { kind: 'tabs', mode: 'mixed' }),
  'drawer-invalid-tab': seen('잘못된 탭', '인라인 안내에서 값을 지우면 첫 탭으로 돌아간다.', { kind: 'tabs', mode: 'invalid' }),
  'drawer-missing': seen('항목 없음', '요청한 ID와 안내를 표시하고 선택을 해제할 수 있다.', { kind: 'tabs', mode: 'missing' }),
  'drawer-header-actions': seen('서랍 머리 동작', 'ID, 제목 링크, 링크 복사, 추가 동작, 확대와 닫기가 보인다.', chrome('compact'), [
    chromeTest, unit('tabs', 'puts the record ID, linked title, copy, expand and close in one toolbar'),
  ]),
  'drawer-footer': seen('하단 동작', '본문을 스크롤해도 하단 동작은 고정된 자리에 남는다.', chrome('compact'), [
    chromeTest, unit('footer', 'tabs from the body to footer actions and returns focus to the opener on close'),
  ]),
  'drawer-expanded': seen('확대 서랍', '확대할 때 본문과 하단 동작의 좌우 여백이 맞는다.', chrome('wide'), [chromeTest, expansion]),
  'drawer-regions-compact': seen('좁은 서랍', '본문, 속성, 대화를 한 스크롤에서 읽는다.', regions('drawer', 'compact'), [layoutTests.drawer]),
  'drawer-regions-wide': seen('넓은 서랍', '오른쪽 속성 열이 고정되며 따로 스크롤된다.', regions('drawer', 'wide'), [layoutTests.drawer]),
  'drawer-regions-omitted': seen('서랍의 본문만', '본문만 선언하면 속성·대화 영역과 오른쪽 열이 생기지 않는다.', regions('drawer', 'wide', { omitted: true }), [layoutTests.drawer]),
  'drawer-navigation-compact': seen('좁은 서랍의 구역 이동', '구역 이동이 보이고 본문 스크롤에서 이동한다.', regions('drawer', 'compact', { navigation: true }), [
    layoutTests.drawer, unit('navigation', 'jumps the shared root to an anchor in the activity region'),
  ]),
  'drawer-navigation-wide': seen('넓은 서랍의 구역 이동', '속성이 오른쪽 열에 놓이면 구역 이동을 가린다.', regions('drawer', 'wide', { navigation: true }), [
    layoutTests.drawer, unit('navigation', 'remounts a declared navigation when the two-column width hides it, closing any menu it opened'),
  ]),
  'page-regions-compact': seen('좁은 페이지', '본문, 속성, 대화를 페이지 스크롤에서 읽는다.', regions('page', 'compact'), [layoutTests.page], ['surface-canvas']),
  'page-regions-wide': seen('넓은 페이지', '속성 열의 높이를 페이지 머리 아래의 보이는 공간으로 제한한다.', regions('page', 'wide'), [layoutTests.page], ['surface-canvas']),
  'page-regions-omitted': seen('페이지의 본문만', '본문이 페이지 너비를 사용하고 빈 영역을 만들지 않는다.', regions('page', 'wide', { omitted: true }), [layoutTests.page], ['surface-canvas']),
  'drawer-reading-initial': reading('drawer', 'initial'),
  'drawer-reading-held': reading('drawer', 'held'),
  'drawer-reading-restored': reading('drawer', 'restored'),
  'drawer-reading-replaced': reading('drawer', 'replaced'),
  'page-reading-initial': reading('page', 'initial'),
  'page-reading-held': reading('page', 'held'),
  'page-reading-restored': reading('page', 'restored'),
  'page-reading-replaced': reading('page', 'replaced'),
  'page-single-region-held': seen('단일 페이지 영역 · 다시 읽기', '대기 화면을 표시하는 동안 이전 답과 초안이 가려지고 높이가 유지된다. 다시 보이면 같은 초안이 남는다.',
    { kind: 'single-region', mode: 'held' }, [
      singleRegionTest, heldSurface('holds drawn output hidden+inert behind stand-in, measures block size and restores every ancestor and descendant scroller on reveal (B6)'),
    ], ['surface-canvas']),
  'page-single-region-terminal': seen('단일 페이지 영역 · 종료', '대상 없음 또는 권한 없음 안내가 이전 답을 대체하고 초안과 읽던 위치를 폐기한다.',
    { kind: 'single-region', mode: 'terminal' }, [
      singleRegionTest, heldSurface('discards the same renderer’s state and stops following old scroll on a terminal outcome'),
    ], ['surface-canvas']),
  'page-region-docked-drawer-held': seen('가려진 영역의 도킹 서랍', '영역이 다시 읽는 동안 서랍에는 닫기와 시각 전용 대기 화면이 남는다. 다시 보이면 같은 초안이 남는다.',
    { kind: 'single-region', mode: 'docked-drawer' }, [
      singleRegionTest, heldSurface('conceals header text, id, subtitle, actions and body behind a visual-only stand-in while preserving mounted state and emitting one role="status"'),
      heldSurface('registers a concealed drawer only after its first reveal'),
    ], ['surface-canvas', 'surface-detail']),
  'drawer-closed': linked('닫힌 서랍', 'Escape로 닫은 뒤 대화상자가 사라진다.', returnToOpener),
  'drawer-opened-from-list': linked('목록에서 열기', '목록 동작을 키보드로 실행하면 서랍이 열려 닫기에 초점을 둔다.',
    platform('detail-drawer-tab-loop', '툴팁이 사라져도 Tab 순서가 이어진다')),
  'drawer-arrived-with-focus': linked('도착 초점 유지', '서랍이 초점을 가져오지 않도록 하면 기존 초점을 유지한다.',
    unit('tabs', 'keeps arrival focus when an alternate detail identity opts out of claiming focus')),
  'drawer-focus-return': linked('열었던 위치로 복귀', '같은 행의 보기 또는 교체된 복귀 대상에 초점을 돌린다.', returnToOpener,
    unit('returnFocus', 'closing hands focus to the element the ref points at now, not the opener that was replaced while the drawer was open')),
  'drawer-focus-return-fallback': linked('대체 초점 위치', '열었던 곳이 비활성이면 보이는 작업 영역으로 돌아간다.',
    unit('pane', 'closing detail skips an inert or collapsed opener and focuses a visible pane fallback')),
  'drawer-escape-priority': linked('Escape 우선순위', '팝업, 확대, 닫기 확인 순으로 처리한다.', expansion),
  'drawer-slot-paused': linked('상세 슬롯 일시 중지', '슬롯은 닫힘을 알리고 팝업이 닫힌다. 중지 중에 마운트한 서랍은 초점을 가져가지 않는다.',
    pause, unit('pause', 'S2: a drawer mounted while paused does not claim focus')),
  'drawer-slot-handed-off': linked('상세 슬롯 인계', '같은 작업 영역의 뒤 서랍이 돌아와 자기 열기 버튼으로 초점을 돌린다.',
    unit('pane', 'a detail resumed after a same-pane handoff returns focus to its own trigger (#3026 C2)')),
  'drawer-identity-changed': linked('대상 변경', '서랍은 남고 비제어 탭과 본문 스크롤을 처음부터 시작한다.',
    unit('identity', 'restarts the uncontrolled tab and the scroll when the identity changes, without remounting the drawer (#1890 item 1)'),
    unit('identity', 'gives a new scroll node at the top when the identity changes (%s), and keeps it when the identity is the same')),
  'drawer-list-left': linked('Finding 목록 조회 권한 없음', 'Finding 목록 조회가 거부되면 펼친 서랍이 닫히고 목록의 권한 안내로 초점이 이동한다.', {
    file: 'platform/findings/src/pages/__tests__/FeatureFindings.denial-focus.test.tsx',
    name: 'moves focus to the list denial card after an expanded Finding closes',
  }),
  'reading-restore-interrupted': linked('읽던 위치 복귀 중단', '사용자가 휠을 조작하면 위치 찾기를 중단하고 알림을 띄우지 않는다.',
    unit('readingGiveUp', 'says nothing when the reader takes over (a wheel) in the window after the wait')),
  'reading-restore-expired': { ...linked('읽던 위치 복귀 만료', '늦은 답을 기다리는 시간이 끝나면 알림을 한 번 보낸다.',
    unit('readingGiveUp', 'says once that the place could not be restored when an activity never answers within the wait')),
    reason: '실제 대기 시간 대신 프레임 시각을 제어하는 단위 검증으로 만료와 알림 횟수를 확인한다.' },
} satisfies Record<string, DetailStateDesign>;
