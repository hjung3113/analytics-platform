## 5. Menu Extension Contract

초기에는 외부 설치형 플러그인이 아니라 **코드 내부 선언형 Menu Registry**로 시작한다.

메뉴·그룹이 선언하는 개념적 정보(Decided — 그룹 표시 행만 Candidate):

| 정보 | 책임 |
| --- | --- |
| 식별자·그룹·이름·경로·아이콘 | 메뉴 탐색과 현재 위치 표시 |
| 필요한 권한·Scope | 플랫폼의 노출 판단과 서버의 접근 검증 |
| 지원 Context | 기간·설비·Equipment Group의 두 층·room_name·Lot·PPID·Recipe·지표 버전의 지원 여부 명시 |
| 시작 화면 코드 미리 받기 (`preload`, 선택) | 앱이 이 메뉴의 주소로 시작하면 호스트가 세션 확인과 함께 한 번 부른다. 화면 코드만 받고 데이터는 조회하지 않는다. 받는 파일마다 그 다운로드의 promise를 배열로 돌려준다. 이 promise가 거절한 오류는 새 버전 안내(§4)를 띄우지 않는다. 코드가 필요한 화면이 다시 받고, 그때의 실패를 알린다. 선언하지 않으면 화면을 그릴 때 받는다 |
| 페이지 유형 | overview / analysis / management / catalog / workflow |
| 선택 기능 | 내보내기·저장된 뷰·주석·비교 지원 여부 |
| 조회 엔드포인트 | 메뉴가 부르는 서버 조회마다: 식별자·소유 메뉴·허용 입력 키·데이터 접근 권한(메뉴 권한과 달라도 됨)·Scope 요구·적용 Context(메뉴가 적용하는 키의 부분집합)·적용 assessment kind(§19)·조회 한도·시간역 병합 가드 적용 여부(`mergeTimeDomain`, §6.3). 요청에는 적용 Context와 입력만 실리고, 서버는 요청이 아니라 자기 선언 사본으로 권한·kind·한도를 판정한다. 선언과 다른 요청 모양(적용하지 않는 Context 키, 적용 키 누락, 선언 밖 입력 키)은 오류다. Scope를 요구하지 않는 조회는 site에 묶인 Context(room_name·Condition·Selection·Lot·Recipe·PPID, §22)를 적용할 수 없다 |
| 쓰기 동작 | 서버 쓰기는 메뉴가 동작마다 선언하고(`ActionSpec`: 식별자·소유 메뉴·허용 입력 키·권한·Scope 요구·동시성 방식 `none`/`version`·다시 읽을 조회 `invalidates`·오래된 조회를 확인할 거절 조건 `invalidatesOnRefusal`(선택, 클라이언트 전용)) 포트의 범용 `menuAction` 하나로 보낸다. 요청에는 동작 id·`scopeId`만 든 `context`·`input`·멱등 키·(버전 방식이면) `expectedVersion`이 실린다. 답은 조회 `ApiResponse`가 아니라 쓰기 전용 `ActionResponse`(`outcome` `ok`·`invalid`·`conflict`·`forbidden`·`not_found`·`error`·`unknown`, 필드 오류, `replayed`)다. 서버 판정 순서·멱등 기록·버전 충돌은 [ADR-0054](../../adr/0054-write-port-declared-actions-idempotency-version.md)와 [실서버 체크리스트](../../integration/real-server-checklist.md) §3. 구현 형식(Candidate): `packages/sdk/contracts/src/adapter/action.ts`. |
| 링크 목적지 (`linkTargets`, 선택) | 이 메뉴가 링크를 거는 다른 메뉴의 id. 필수 목적지의 조립 시점 검사와 없는 목적지의 처리는 [§22](../cross-menu-links.md#22-cross-menu-context-link) |
| 여는 객체 (`opensObject`, 선택) | 목적지가 받을 객체 종류와 id 입력 위치. 검증·목록 규칙은 [§22](../cross-menu-links.md#22-cross-menu-context-link) |
| 대상 연결 목록 (`subjectLinks`, 선택) | 출발 메뉴가 종류별 머리 목록을 opt-in. `true`는 subjectPageKeys, `{ param }`은 경로 값. [§22](../cross-menu-links.md#22-cross-menu-context-link) |
| Sidebar 그룹 표시 (`hideLabelWhenSingle`, Candidate) | 그룹이 선언하면 확장된 사이드바에서 보이는 메뉴가 하나일 때 섹션 제목을 생략한다. 기본값은 생략하지 않음 |

**열린 메뉴 어휘(Decided, [ADR-0072](../../adr/0072-open-menu-vocabulary-app-declared-branded-ids.md)):** 그룹 id·공간 id·메뉴 권한은 `@ap/contracts`의 브랜드 문자열이고(`groupId('…')`·`spaceId('…')`·`menuPermission('…')`로 만든다), SDK는 그 값 목록을 갖지 않는다. 닫힌 목록은 앱이 선언한다 — 공간·그룹은 `SPACES`·`GROUPS`, 메뉴 권한은 `createRegistry({ permissions })`에 넘기는 목록이다. `createRegistry`는 선언되지 않은 그룹·공간·권한과 모양이 틀린 id를 `RegistryError`로 거부하고, Kernel 고유 권한(`KERNEL_PERMISSIONS`)과 앱이 선언한 권한의 `:` 앞부분을 모듈 id가 쓸 수 없는 예약 네임스페이스로 본다. 전체 목록은 `registry.permissions`다. 새 그룹·공간·권한은 계약 패키지가 아니라 앱 조립 파일을 고친다. 모듈(ADR-0053)도 자기 엔드포인트·쓰기 권한을 `menuPermission('<모듈 id>:<이름>')`으로 적는다. 엔드포인트·쓰기 spec의 `permission` 타입은 넓히지 않고 클라이언트는 이를 판정에 쓰지 않으며, 최종 판정은 서버다.

**메뉴 권한 합성(Decided):** 메뉴는 `permission` 하나(주 권한)에 선택적 `additionalPermissions`(읽기 전용 `Permission[]`)를 더해 선언할 수 있고, 열려면 둘을 **모두(AND)** 가져야 한다. OR·식·합성 권한은 없다. 순수 함수 `menuPermissions(menu)`(`@ap/contracts`)가 `[permission, …additionalPermissions]`를 돌려주고, 모든 메뉴 접근 판정(`canOpen`·사이드바/전역 목록·`resolveLink().allowed`·직접 URL·`RouteOutlet`·활용률·최근 방문·저장된 뷰 포트)이 이 목록 전체를 `every`로 본다. `createRegistry`는 빈 배열, 주 권한을 되풀이하거나 중복된 항목, 모양이 틀리거나 플랫폼 어휘(Kernel + 앱 선언)에 없는 권한, 모듈 메뉴의 `additionalPermissions`(ADR-0053은 모듈 메뉴에 권한 하나)를 `RegistryError`로 거부한다. 두 권한은 서로를 넓히거나 함의하지 않으며, 표시 판정일 뿐 서버 권한 판정은 그대로 최종이다. 공간 진입 권한(§9.1)은 이와 별개로 앞에서 함께 적용된다. 기능 권한은 Kernel 권한 `features:access`다(이전 `feedbackops:access`는 별칭 없이 제거).

메뉴와 그룹이 선언하고 Shell이 소비한다. 필드명·TypeScript 타입·등록 방식은 구현 설계에서 구체화한다(그룹 표시 행의 필드명 `hideLabelWhenSingle`은 Candidate). 조회 엔드포인트 선언의 구현 형식(Candidate)은 `packages/sdk/contracts/src/menu/menu-query.ts`의 `EndpointSpec`이고, 결정과 이유는 [ADR-0019](../../adr/0019-menu-query-endpoint-declaration.md)다.

페이지 키(`pageKeys`·`contextResetKeys`), 상세 경로(`parent`·`navHidden`), Scope 필요 여부(`requiresScope`), 지표 초기화(`initializesMetric`), 그룹 대표(`primary`, 그룹당 정확히 하나)도 메뉴가 선언한다. `createRegistry`가 시작 시 중복·충돌·공간 규칙을 검증한다([패키지 경계](../../integration/platform-packages.md) §5). 필드명은 Candidate다.

드릴 단계의 대안 나누기 기준은 `DrillLevel.bases`에 `{ id, label }` 목록으로 선언한다([ADR-0178](../../adr/0178-drill-alternative-basis.md)). `label`은 문자열 또는 언어를 받아 문자열을 돌려주는 함수다. Registry는 목록이 비어 있지 않으면 `basisKey`를 요구하며, 단계 안에서 비어 있거나 중복된 id를 거부한다. 마지막 대안을 제거한 뒤에도 기준 키를 등록해 두면 옛 링크와 저장된 뷰에서 한 단계 위로 복구할 수 있다. 기준 키는 보이는 단일 `pageKeys` 및 `contextResetKeys` 항목이며 단계 값 키도 보여야 한다. 기준 키는 단계 값 키·다른 기준 키·`returnTo`·반복 키·분석 선택 키·페이지 조건 키·Condition 프리셋 키·`drill.resetKeys`와 겹칠 수 없다.

**기능 메뉴의 조회 권한:** 선택 필드 `MenuMeta.requiredCapability`의 `id`에 앱의 조회 권한을 선언한다. Registry는 선언을 메뉴에 담아 전달하고, 메뉴 진입은 `permission`·`additionalPermissions`로 판정한다. 서버가 각 요청의 접근을 판정한다. 기능 다리는 메뉴에 `managedSystem` 페이지 키가 있으면 이 권한으로 목록 범위의 «범위 밖»을 표시한다. `requiredCapability.scopePicker: 'page'`는 메뉴 본문이 범위 선택기를 그릴 때 선언한다. `requiredCapability.requestOnMenuDenial: { label, roleRequired }`는 메뉴의 주 권한(`permission`)이 진입을 막을 때 그 메뉴가 선언한 권한의 요청 가능 여부를 확인한다. 권한 이름은 슬롯 상태의 `missing`에, 역할 요건에 막힌 경우 역할명은 `requiredRole`에 현재 언어로 전달한다. 선언이 없거나 추가 권한이 진입을 막으면 일반 요청 경로를 따른다. 일반 요청 링크를 제공할 때는 차단 화면의 복귀 주소를 함께 전달한다. `requiredCapability`는 메뉴의 보임·진입 판정에 쓰이지 않는다. 그래서 모두에게 열린 메뉴도 선언할 수 있고, `requestOnMenuDenial`은 요청 대상만 정한다: 메뉴 안 거부 카드가 `AccessRequestEntry kind="link"`에 이 메뉴의 주 권한을 대상으로 주면 같은 선언으로 미리 채운 요청 링크를 연다(L-03).

**메뉴 검색어(Decided):** 메뉴는 선택 필드 `keywords { ko?: string[], en?: string[] }`로 «이 메뉴를 부르는 다른 말»을 선언한다. 기본은 빈 목록이라 선언하지 않은 메뉴는 그대로다. 플랫폼은 동의어 사전을 갖지 않고, 「장비」「택트」「게시판」 같은 현장 용어는 메뉴가 선언한다(도메인 지식은 메뉴 쪽). 명령 팔레트의 일치 규칙은 Shell 한 곳에 있다: 비교 전에 공백·대소문자를 없애고, 여러 단어는 단어마다 일치해야 하며(AND), 순위는 메뉴 이름 > `keywords` > 그룹·시스템 이름(여러 단어는 가장 낮은 순위를 따른다), 같은 순위에서는 최근 방문 순서다. 접근 가능한 예정 메뉴는 일치 순위와 관계없이 마지막 「준비 중」 묶음으로 보이며 각 행에 「예정」을 표시한다. 결과가 0건일 때만 질의가 메뉴 이름·`keywords`와 한 글자(삽입·삭제·치환) 차이인 후보를 「이 메뉴를 찾으셨나요」 아래에 보여 주고, 없으면 「일치하는 메뉴가 없습니다.」를 쓴다.

사이드바 하위 항목(`navViews`, Candidate, [ADR-0081](../../adr/0081-feedbackops-operator-screens-platform-frame.md)): 메뉴가 `{ id, label, page }[]`를 선언하면 펼친 사이드바가 그 메뉴 행 아래에 들여 쓴 행을 하나씩 그리고, 각 행은 그 메뉴로 `page` 프리셋을 붙여 이동한다(carry set 키는 현재 화면 값을 따른다). Registry는 프리셋이 비어 있지 않을 것(빈 `page`는 부모 행과 같은 곳을 가리키는 중복 행), 프리셋 키가 그 메뉴의 `pageKeys`일 것, carry set 키·`focus`가 아닐 것, 메뉴 안에서 `id`가 겹치지 않을 것, ko/en 라벨이 비어 있지 않을 것, `navHidden` 메뉴에 두지 않을 것을 검증한다. 보기가 현재인 때는 프리셋 키가 모두 URL의 page 값과 같을 때이고(여럿이면 키가 가장 많은 것) 그때는 **그 보기만** `aria-current="page"`를 갖고 부모 행은 갖지 않는다. 일치하는 보기가 없으면 부모 행이 기존 규칙을 유지한다. 접으면 사이드바가 없어(레일만) 하위 항목도 없다. 보기는 팔레트 항목도 즐겨찾기·최근 방문 대상도 아니다.

**동적 사이드바 계층(Decided, [ADR-0118](../../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)):** 코드 선언인 `PlatformMenuEntry.navTree`는 JSON `MenuMeta`가 아니라 Kernel 항목에 둔다. 형태는 `{ label: Text, Source: ComponentType<{ children: (source: HierarchySource) => ReactNode }>, mode?: 'drill' | 'tree', refreshOn?: readonly string[], EmptySearchAction?: ComponentType, levelIcon?: (kind: string) => ComponentType<{ className?: string }> | undefined, currentNodeId?: (location: { menuId: string, params: Record<string,string>, page: (key: string) => string | null }) => string | null }`다. 기본은 한 단계씩 탐색하는 `drill`, `tree`는 메뉴가 선택한다. 결과가 0건으로 확정된 검색에는 메뉴가 선언한 `EmptySearchAction`을 표시한다. 아이콘은 메뉴가 선언한 종류에만 있고 기본 아이콘은 없다. `Source`는 모듈 수준의 안정된 컴포넌트이며 메뉴의 선언된 엔드포인트를 `useMenuFetch`로 조립한다. 모듈 수준 fetch나 현재 화면의 Context에 의존하지 않는다. 셸은 선언 메뉴가 보이고 `canOpen`일 때만 `Source`를 마운트한다. `currentNodeId`는 선언 메뉴 또는 그 메뉴의 `navHidden` 자식 경로에서만 호출하고 `page`는 숨겨진 page key도 읽는다.

`navTree.refreshOn`에 선언한 조회 ID가 쓰기의 `invalidates`에 있으면 열린 계층이 기존 `refreshEpochs`를 따라 다시 읽는다.

Kernel은 Provider별 계층 갱신 신호를 하나 둔다. 탭 복귀 때 visibility·focus를 한 번으로 합친다. online manager는 연결 복구를 따로 알린다. 응답 완료 후 30초 기준은 탭 복귀에만 적용한다. 보이는 탭의 focus는 무시한다. 일반 화면 쿼리는 두 이벤트로 다시 보내지 않는다.

화면의 명시적 다시 읽기와 화면이 현재 요청의 종결 응답으로 수락한 `forbidden` 또는 `not_found`만 해당 메뉴 ID로 알린다. HTTP 어댑터의 `error / http_404`도 `not_found`로 분류한다. 소유 화면에 거부 안내가 처음 표시될 때 이전 계층 이름은 이미 가려져 있다. 선언 메뉴와 그 메뉴를 부모로 둔 숨은 자식 경로는 Registry에서 같은 계층에 연결된다. 취소·교체·비활성 조회와 다른 메뉴의 응답, Source가 `useMenuFetch`로 수행하는 분리 조회는 신호를 만들지 않는다.

계층을 소유한 화면의 명시적 다시 읽기 단추는 기존 콜백을 `useScreenReadRetry`로 연결한다. 열린 계층만 신호를 구독하며 표시는 [§13 HierarchyNav](../components/13-05-hierarchynav.md#hierarchynav)를 따른다.

Registry는 `navTree`와 `navHidden`의 병존, `navViews`의 병존(빈 배열 포함), 같은 공간·그룹의 두 번째 선언, 비어 있는 ko/en 제목을 거부한다. `ModuleMenuEntry.navTree`는 `undefined`다. 노드는 Registry에 등록하지 않고 이미 등록된 메뉴를 안정 객체 ID로 연다. 데이터·캐시·키보드 계약은 [§13 HierarchyNav](../components/13-05-hierarchynav.md#hierarchynav), 셸 배치는 [§7–8](../layout/07-application-shell.md#7-application-shell)이 소유한다.

화면(`component` 또는 `moduleScreen`) 없이 manifest만 등록한 메뉴도 허용한다. 사이드바와 명령 팔레트에 「예정」으로 표시하며, `navHidden: true`를 함께 선언하면 사이드바·명령 팔레트·즐겨찾기에서 숨기고 직접 주소로만 연다. 직접 주소에서는 준비 중인 메뉴를 `Panel`에 이름 붙이고, 같은 그룹 또는 공간에서 권한상 열 수 있는 구현 화면을 「지금 쓸 수 있는 화면」으로 안내한다. 링크가 성립하는 공개 정적 경로만 표시한다.

**사이드바 행 숨김:** `sidebarHidden: true`는 일반 사이드바 행과 레일 그룹 진입 후보에서만 뺀다. 검색·즐겨찾기·최근 방문은 기존 판정을 따른다.

**팔레트 검색 선언:** 메뉴의 선택적 `searchAliases: readonly string[]`는 이름과 기존 검색어에 매칭 후보를 더한다. `paletteDescription: Text`는 검색 결과 이름 아래, 전체 경로 위에 한 줄 설명을 제공한다. 생략하면 기존 검색과 설명 없는 행을 유지한다. Registry의 메뉴 가시성·권한·공간 진입 판정은 그대로다.

**조회 실행 선언(Decided, [ADR-0061](../../adr/0061-query-draft-applied-address-and-required-gate.md)):** Registry는 `pageType: 'analysis'`의 생략된 조회 모드를 `apply`로, 다른 페이지 유형의 생략된 모드를 live로 해석한다([ADR-0170](../../adr/0170-analysis-apply-and-saved-view-defaults.md)). `query: { mode: 'live' }`로 일괄 적용을 명시적으로 끌 수 있으며, live 선언에는 Apply 전용 필드(`autoApplyDefault`·`applyPeriodOnLegacyEntry`·`required`)를 둘 수 없다. Apply 선언은 `autoApplyDefault`와 `required.context`·`required.anyContext`·`required.page`로 첫 진입 및 필수값을 설정한다. `required.context`는 모든 키, `required.anyContext`는 하나 이상의 키가 있어야 한다. `anyContext`는 비어 있지 않고 중복 없는 목록이며 `time`이나 `required.context`의 키를 포함할 수 없다. Apply는 time capability가 apply여야 하며 필수 Context는 메뉴가 apply하는 알려진 키, 필수 page는 `pageKeys`와 비어 있지 않은 ko/en label이어야 한다. Scope는 `requiresScope`로 선언한다. 엔드포인트의 선택적 `requiredContext`와 `requiredAnyContext`도 그 엔드포인트가 apply하는 키만 받는다. Apply 메뉴와 엔드포인트가 함께 apply하는 키의 명시적 required 선언은 일치해야 한다(등록 검증). 메뉴의 `anyContext`를 모두 적용하는 엔드포인트는 같은 키 집합을 `requiredAnyContext`에 선언한다.
일부만 적용하는 보조 엔드포인트에는 이 일치를 요구하지 않는다. 서버는 [ADR-0019](../../adr/0019-menu-query-endpoint-declaration.md)의 모든 투영 필드 구조적 존재 검사에 더해 required의 의미적 존재를 검사하고 `requiredAnyContext`가 하나도 없으면 `requiredContext` 누락과 같은 오류 봉투로 응답한다. 초안 API·실행은 §11, 서버 표본은 [연결 체크리스트](../../integration/real-server-checklist.md) §4를 따른다.

**Apply 첫 진입 기본 조회(Decided)**. `query.autoApplyDefault: true`인 메뉴는 유효한 맨 주소로 처음 열 때 기본 기간(§6.3)을 현재 주소에 replace로 반영한다. 기간·전역 조회 조건·메뉴 page key가 있는 주소는 그대로 사용한다. 옵션을 생략하거나 `false`로 두면 기본 기간은 초안에 채워진다.

live에서 전환한 메뉴는 `query.applyPeriodOnLegacyEntry: true`를 `autoApplyDefault`와 함께 선언할 수 있다. 유효한 첫 진입 주소에 기간 양끝이 모두 없고 조건이 있으면 그 조건과 page 키를 그대로 두고 기본 기간만 replace로 채운다. 이 경로에서는 개인 기본 뷰를 적용하지 않는다. 명시·부분·무효 기간은 그대로 처리하며 옵션을 생략한 메뉴에는 적용하지 않는다.

맨 주소의 메인 화면은 Scope 검증을 기다린 뒤 개인 기본 뷰를 우선 적용한다. 판정이 끝날 때까지 조회 바의 기간·대상·조건 편집, 최근 조건 복원, 적용과 선언된 페이지 조건 편집을 막는다. 공용 `PageFilterBar`도 이 동안 입력을 잠그고 `aria-busy`로 표시한다. 도착하는 적용 주소가 초안을 다시 맞추므로, 잠그지 않으면 판정 중의 편집이 사라진다. 저장된 뷰 선택과 저장본 복원은 §21.3을 따른다. Scope 선택은 계속 쓸 수 있다. Scope 검증이 실패하면 해당 진입의 자동 적용을 끝내고 편집을 허용한다. 같은 Scope를 다시 검증해도 자동 적용은 재개하지 않는다. Scope나 세션이 바뀌면 유효한 맨 주소에서 다시 판정한다. 기본 뷰가 없거나 주소를 바꾸지 못했거나 저장 뷰 기능을 쓸 수 없으면 기본 기간을 반영한다. 개인 기본 뷰를 읽기 시작한 뒤 목록·기본 ID·뷰 조회에 한 판정당 3초를 준다. 상세 영역을 여닫아도 마감 시각은 유지하고, 적용 주소를 쓸 때 현재 상세 영역 상태를 보존한다. 마감까지 읽기가 끝나지 않으면 늦은 응답을 버리고 편집을 허용한다. 기본 기간을 적용했거나 시계가 없어 조건을 직접 입력할 수 있음을 알림으로 한 번 안내한다.

`savedViewSupport`를 선언한 메뉴는 화면을 불러오기 전부터 기본 뷰를 읽을 수 있다. `useSavedViewSupport`로 등록하는 메뉴는 화면 로딩이 끝날 때까지 기다린다. 별도 호스트는 이 경우 화면 Suspense의 fallback에 `ScreenContentLoading`을 둔다. 저장 뷰 컨트롤은 읽기를 공유한다. 컨트롤이 없으면 첫 진입에서 기본 ID와 해당 뷰만 읽는다. 같은 메뉴에서 경로 매개변수가 바뀌면 새 주소로 선택을 재판정하며 같은 경로의 쿼리 편집은 선택을 유지한다.

보드 칸은 live 메뉴와 같은 경로로 기본 기간을 곧바로 반영한다. 개인 기본 뷰를 읽거나 편집을 잠그지 않는다. 필수 Scope 검증은 데이터 조회에 계속 적용한다.

