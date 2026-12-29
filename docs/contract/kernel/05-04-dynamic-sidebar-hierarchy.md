### 동적 사이드바 계층 (Decided)

결정: [ADR-0118](../../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)

코드 선언인 `PlatformMenuEntry.navTree`는 JSON `MenuMeta`가 아니라 Kernel 항목에 둔다. 형태는 `{ label: Text, Source: ComponentType<{ children: (source: HierarchySource) => ReactNode }>, mode?: 'drill' | 'tree', refreshOn?: readonly string[], EmptySearchAction?: ComponentType, levelIcon?: (kind: string) => ComponentType<{ className?: string }> | undefined, currentNodeId?: (location: { menuId: string, params: Record<string,string>, page: (key: string) => string | null }) => string | null }`다. 기본은 한 단계씩 탐색하는 `drill`, `tree`는 메뉴가 선택한다. 결과가 0건으로 확정된 검색에는 메뉴가 선언한 `EmptySearchAction`을 표시한다. 아이콘은 메뉴가 선언한 종류에만 있고 기본 아이콘은 없다. `Source`는 모듈 수준의 안정된 컴포넌트이며 메뉴의 선언된 엔드포인트를 `useMenuFetch`로 조립한다. 모듈 수준 fetch나 현재 화면의 Context에 의존하지 않는다. 셸은 선언 메뉴가 보이고 `canOpen`일 때만 `Source`를 마운트한다. `currentNodeId`는 선언 메뉴 또는 그 메뉴의 `navHidden` 자식 경로에서만 호출하고 `page`는 숨겨진 page key도 읽는다.

`navTree.refreshOn`에 선언한 조회 ID가 쓰기의 `invalidates`에 있으면 열린 계층이 기존 `refreshEpochs`를 따라 다시 읽는다.

Kernel은 Provider별 계층 갱신 신호를 하나 둔다. 탭 복귀 때 visibility·focus를 한 번으로 합친다. online manager는 연결 복구를 따로 알린다. 응답 완료 후 30초 기준은 탭 복귀에만 적용한다. 보이는 탭의 focus는 무시한다. 일반 화면 쿼리는 두 이벤트로 다시 보내지 않는다.

조회가 `forbidden`이나 `not_found` 응답을 받아들이면, 거부 안내를 표시하기 전에 그 조회의 메뉴가 속한 계층에 알린다. HTTP 어댑터의 `error / http_404`도 `not_found`로 본다. 조회를 보낼 때 메뉴를 정한다. 다른 화면으로 이동해도 같은 계층에 알린다. 선언 메뉴와 그 메뉴를 부모로 둔 숨은 자식 경로는 Registry에서 같은 계층에 연결된다.

열린 계층은 신호를 받으면 이전 이름을 가리고 다시 읽는다. 이름을 가린 채 다시 읽는 동안 같은 계층의 조회 거부 신호는 이 갱신에 합친다. 계층이 닫혀 있으면 신호를 보관하지 않는다. 취소되거나 교체된 조회, 이전 세션의 조회, 빌린 패널의 조회와 분리 조회는 알리지 않는다. 조회 결과를 표시하는 곳이 사라지는 순간 응답이 도착하면 사이드바 계층을 한 번 더 갱신할 수 있다. 같은 응답을 다시 표시해도 다시 알리지 않는다.

계층을 소유한 화면의 명시적 다시 읽기 단추는 기존 콜백을 `useScreenReadRetry`로 연결한다. 열린 계층만 신호를 구독하며 표시는 [§13 HierarchyNav](../components/13-05-hierarchynav.md#hierarchynav)를 따른다.

Registry는 `navTree`와 `navHidden`의 병존, `navViews`의 병존(빈 배열 포함), 같은 공간·그룹의 두 번째 선언, 비어 있는 ko/en 제목을 거부한다. `ModuleMenuEntry.navTree`는 `undefined`다. 노드는 Registry에 등록하지 않고 이미 등록된 메뉴를 안정 객체 ID로 연다. 데이터·캐시·키보드 계약은 [§13 HierarchyNav](../components/13-05-hierarchynav.md#hierarchynav), 셸 배치는 [§7–8](../layout/07-application-shell.md#7-application-shell)이 소유한다.
