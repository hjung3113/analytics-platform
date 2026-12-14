### HierarchyNav

Decided ([ADR-0118](../../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)). `@ap/components`의 `HierarchyNav`는 메뉴가 준 `HierarchySource`를 지연 로딩·가상화하는 동적 사이드바 조각이다. `menuId`, `label`, `source`, 선택 `mode`(기본 `drill`), `currentNodeId`, `levelIcon`, `pageSize`, `state`, `onNavigate`, `emptySearchAction`을 받는다. `useHierarchyNavState(menuId)`가 만든 `HierarchyNavState`를 셸이 보유해 펼친 구역과 접힌 팝오버가 같은 페이지·조상·검색·확장 상태를 읽는다. 키는 메뉴 ID + Provider의 화면 세션 세대 + 적용 Scope이며 이 신원이 바뀐 렌더에서 이전 노드를 숨긴다. 저장소·URL에 이 탐색 상태를 쓰지 않는다. 페이지 규칙은 페이지 조건 트리와 같다: 한 커서 체인에서 노드 id는 유일하고(사이드바는 페이지 사이 중복 id를 걸러 내고, 값을 모으는 페이지 조건 트리는 오류로 본다), 요청한 `limit`을 넘는 응답·반복되거나 순환하는 커서·바뀐 `totalCount`·마지막 페이지가 총개수와 다른 목록은 «끝»이 아니라 `error`다.

권한이 있고 열려 있는 사이드바 계층은 [Kernel의 갱신 신호](../kernel/05-00-menu-extension-contract.md#5-menu-extension-contract)와 선언된 조회 세대를 구독한다. 닫거나 권한을 잃으면 구독을 해제하고 진행 중인 조회를 중단한다. 다시 열면 현재 신원과 조건으로 조회한다. 셸은 `useHierarchyNavState`의 선택 인자 `canRead`로 오프라인 조회를 기다렸다가 연결 복구 때 한 번 보낸다. `HierarchyNav`를 직접 마운트하면 기본 동작에 따라 연결 상태와 관계없이 Source를 호출한다.

탭 복귀는 마지막으로 수락한 계층 응답이 끝난 뒤 30초가 지나면 한 번 갱신한다. 빈 결과와 조회 실패도 완료 시점부터 센다. 진행 중인 조회가 있으면 거기에 합친다. 관련 쓰기·화면의 명시적 다시 읽기·연결 복구는 응답 나이와 관계없이 갱신한다. 이 갱신들은 새 응답이 올 때까지 표시가 허용된 이름과 목록 위치를 유지한다. 소유 화면의 조회 거부는 즉시 이전 이름을 가리고 다시 읽는다. 이미 이름을 가린 재확인에는 같은 계층의 화면 거부를 합친다. 이후 갱신도 가린 이름을 되살리지 않는다. 교체되는 조회는 취소하고 늦은 응답을 버린다.

갱신은 필요한 루트·분기·검색 페이지와 조상 조회를 처음부터 다시 읽어 커서 체인을 새로 시작한다. 검색어와 새 응답으로 확인된 펼침을 유지한다. 사라진 노드와 현재 위치 표시는 제거한다. 페이지 조건·정렬·검색·이동과 무관한 쓰기는 기존 계층을 갱신하지 않는다.

`HierarchySource`가 조회 실패를 `HierarchyFailure(kind, message, response)`로 전달하면 `HierarchyNav`는 해당 조회 위치에 §19 상태를 표시한다. 계층 자체의 권한 거부나 대상 없음 응답은 해당 조회의 이전 이름을 지우고 화면에 갱신 신호를 보내지 않는다. 분기 조회가 거부되면 그 분기의 하위 검색 결과와 현재 위치 표시를 지운다. 저장한 조상 경로나 루트까지 이어진 경로로 다른 분기임을 확인한 검색 결과만 유지한다. 조상을 확인하지 못한 결과는 현재 검색의 새 응답에서 다시 확인할 때까지 숨긴다. 일시적인 연결 오류가 나면 표시가 허용된 행을 유지하고 그 아래에 오류와 다시 시도를 표시한다. 다시 시도하는 동안에도 그 행을 유지한다. 거부·과대 응답에는 같은 요청의 재시도 버튼을 두지 않는다. 깊은 링크의 조상 응답에 같은 요청의 재시도가 없으면 검색 결과를 우선 표시한다. 검색어만 지우면 복원 안내로 돌아오고, 결과를 펼치면 현재 노드가 바뀔 때까지 펼친 분기를 탐색할 수 있다. 응답을 생략하면 기존 계층 탐색 상태와 재시도 동작을 유지한다.

선택 `emptySearchAction`은 현재 검색이 성공적으로 끝나 결과와 다음 페이지가 모두 없을 때 검색 결과 아래에 표시한다. 첫 탐색, 로딩, 오류, 대상 없음 상태에서는 표시하지 않는다. 호출자가 동작의 이동과 권한 확인을 맡는다.

`HierarchyNav`의 항목 라벨은 `TooltipProvider` 밖에서 렌더링하면 오류가 난다.

- 순수 계약은 `@ap/contracts`의 `HierarchyNode`(`id`, `parentId?`, `kind`, `label`, `hasChildren`, 선택 `target: { menuId, params?, page? }`), `HierarchyPage`(`nodes`, `nextCursor?`, `totalCount?`), `HierarchySource`다. `listChildren({ parentId, cursor?, limit?, signal? })`, `resolveAncestors(nodeId, signal?)`, 선택 `searchNodes({ query, cursor?, limit?, signal? })`를 받는다. 조상은 루트부터 바로 위 부모까지이며 요청 노드는 제외한다. 개수 생략은 알 수 없음이고 0이 아니다.
- 한 호출은 기본 50개·최대 200개(성능)다. 첫 렌더에 전체 트리를 받지 않는다. 페이지는 ID로 중복 제거하고 긴 목록은 가상화한다. 검색은 200ms 지연 후 요청하고 이전 요청은 취소한다. 자신의 취소된 signal만 결과를 버리는 근거다(정합성); 다른 `AbortError`는 재시도 가능한 오류다. 논리 깊이·선택 수 제한은 없다.
- `drill`은 한 단계 목록과 루트에서 숨기는 뒤로 행을 쓴다. `tree`는 평탄화된 `tree/treeitem`, `aria-level`, `aria-posinset`, 알려진 `aria-setsize`(미상은 -1), `aria-expanded`와 ↑↓←→·Home·End·Enter·Space를 지원한다(접근성). 시각 들여쓰기는 60px에서 멈추지만 논리 깊이는 계속된다. target 열기와 하위 탐색은 별도 조작이다.
- 목적지는 Kernel `resolveLink(menuId, { params, page })`로 검증하고 허용된 것만 `PlatformLink via="sidebar"`로 연다. 미등록 메뉴·불완전 경로·거부된 대상은 href 없는 행이다. 현재 노드는 `aria-current="location"`, 고정 메뉴의 유일한 `aria-current="page"`는 유지한다.
- 깊은 링크는 조상을 복원하고 필요한 경로의 커서 페이지를 찾아 현재 행에 `scrollIntoView({ block: 'nearest' })`만 한다. 최초 로드에 focus를 옮기지 않는다. 키보드 조작 뒤에만 행 포커스를 옮긴다. 경로를 끝까지 읽어도 대상이 없으면 삭제 상태를 보인다.
- `HierarchyFailure`는 `forbidden | deleted | error`로 거부하고 `isHierarchyFailure`가 구조로 확인한다(패키지 사본 간 `instanceof` 금지). 로딩·빈·오류+재시도·권한 없음·삭제 상태를 구분한다. 서버는 권한이 있는 노드만 돌려주며 SDK는 경로로 권한을 추론하지 않는다. 모든 안내는 Kernel ko/en i18n이다.
- 행은 `@ap/ui`의 CVA 기반 `navRowVariants`(`active`, `collapsed`, `inset`, 기존 기능 행용 `feature`), `NavCurrentMarker`, `navDrillAffordance`를 공유한다. `Button variant="navigation"`은 선택 옵션이다. `SearchInput size="toolbar"`는 `aria-label`·`clearLabel`을 받고, native cancel을 숨기고 입력 안 지우기 하나와 Esc만 쓴다. 기존 기본 모양은 유지한다. 잘린 라벨만 ResizeObserver로 확인해 tooltip을 열고, 별도의 행별 TooltipProvider나 native title은 없다. 목록은 남은 공간을 행 피치 배수·최대 10행으로 쓰며 목록 안 스크롤 하나만 둔다.

합성 소비자는 제품 메뉴가 아닌 테스트 Registry다. `@ap/components/testing`의 `createSyntheticHierarchySource({ nodes, depth, delayMs?, failures? })`는 기본 5,000개·6단계, 커서·검색·취소를 제공한다. `failures` 키는 `children:root`, `children:<id>`, `ancestors:<id>`, `search:<query>`이며 값은 실패 kind다. `stubHierarchyGeometry()`는 jsdom 가상화가 0행으로 통과하지 않도록 실제 치수·스크롤을 모사한다. 본문 `HierarchyExplorer`·`HierarchyBreadcrumb`은 미구현·보류다([백로그](../../../.planning/backlog.md)).

