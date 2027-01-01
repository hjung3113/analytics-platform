### 6.4 URL 계약 (Decided; 필드명·enum 문자열은 Candidate)

설비 축 id `customGroup`은 플랫폼 예약이며 URL의 `equipmentGroup` 배열 맵에서 그룹 id의 비어 있지 않은 문자열 배열로 보존한다. 조회할 때 현재 Scope에 대해 읽을 수 있는 `custom-group` 저장 뷰를 찾고 `listEquipmentFacts`의 현재 소속으로 그룹 멤버를 계산한다. 선택한 그룹 구성원의 합집합을 기존 Selection과 교집합하고 Condition에서 `customGroup`을 제거한 뒤 메뉴에 전달한다. URL과 전역 Context에는 원래 그룹 id가 남는다. 그룹이 없거나 읽을 수 없거나 Scope가 맞지 않으면 id와 사유를 보여 주고 조회를 막으며, 사실 포트가 없거나 실패해도 빈 집합으로 대체하지 않는다. `customGroup`과 `membershipBasis=asOf`를 함께 둔 URL은 거부하고 Apply 초안에서는 이유와 함께 적용을 막는다. 이 축은 Condition 프리셋에 관계없이 항상 보존되며, 그룹이 없는 기존 조회에는 추가 읽기를 하지 않는다([ADR-0164](../../adr/0164-target-picker-dialog-and-custom-groups.md), §21).

**페이지 조건 codec (Candidate; API 이름 Candidate):** `@ap/kernel`의 `decodePageConditions`/`encodePageConditions`는 §5의 선언 키만 해석한다. 부재는 제약 없음이며 select의 선언 기본값도 URL에 자동 삽입하지 않는다. select/search는 단일 pair, multi·묶음 목록·tree는 값마다 하나의 pair를 쓰고 순서를 유지한다. 명시적 빈 선택은 예약 토큰 `~none` 하나다. 실제 값의 첫 글자가 `~`면 `~`를 하나 더 붙여 쓴다(`~none` 값 → `~~none`). 다른 값과 `~none`을 섞거나 이스케이프하지 않은 다른 `~` 토큰을 쓰면 오류다.

range는 `min..max`로 쓴다. 한쪽 경계는 비울 수 있으나 둘 다 비울 수 없고, 숫자는 유한수이며 min ≤ max다. date는 §6.3의 `YYYY-MM-DDTHH:mm:ss` wall-clock 문자열을 각 from/to 키에 쓰며 시간대 변환을 하지 않는다. 양쪽이 있으면 from < to다. 잘못된 달력·숫자·역전·단일 키 반복·빈 문자열은 거부하며 추정·보정하지 않는다. codec은 오류 범주의 값을 반환하지 않고 `issues`에 key·categoryId·reason을 반환한다. 원래 pairs는 변경하지 않는다. 인코더는 오류가 있으면 `PageConditionError`로 거부하고 Apply 초안 검증도 같은 판정을 쓴다.

옵션에 없는 문법상 유효한 id는 그대로 보존한다(ADR-0059 결정 2). 서버가 유효성·권한을 최종 판정하며 표시 문구는 UI가 맡는다. `PAGE_CONDITION_LIMITS`는 표 필터의 `FILTER_PARAM_LIMITS`와 같은 예산을 사용한다: 범주당 모든 목록을 합쳐 최대 50값, 메뉴의 선언 키 전체는 `URLSearchParams`의 `<key>=<value>&` 합계 최대 2400자다. 초과는 사유와 함께 거부하며 자르지 않는다. `hiddenPageKeys`는 기존 숨김·공유·저장 규칙을 그대로 따른다.

`derivePageConditionExtension`/`summarizePageConditions`는 렌더링 없는 순수 함수다. 선언된 키의 `pageSummary`·`appliedPageSummary`·`issues`·임의 후보의 `historyPageSummary`는 SDK가 소유하고, 그 밖의 키는 메뉴가 제공한 항목을 유지한다. 초안·적용값·이력 후보를 각각 해석하며 로드되지 않은 옵션이나 알 수 없는 id 때문에 값을 버리지 않는다. 비동기 옵션 조회·후보별 메타데이터 수명과 표시 연결은 S2가 소유한다.

**주소 상태 (Decided, [ADR-0180](../../adr/0180-address-bar-state-id.md)).** 호스트 기본값은 `addressMode: 'v1'`이다. `'state'`를 요청해도 `addressStates`가 없으면 v1 모드로 시작한다. 호스트가 `addressStates`를 주입하고 `'state'`를 선택하면 위치 어댑터의 브라우저 경계에서 메뉴 경로를 `?s=<id>`로 표시한다. Kernel 내부, 메뉴 링크, 반환 주소, 즐겨찾기, 최근 방문과 저장된 뷰는 앱 상대 v1 주소를 사용한다. `s`는 플랫폼 예약 키로, Registry는 메뉴의 `pageKeys`·`hiddenPageKeys`·`navViews` 및 carry set 선언에서 이를 거부한다. `setPage`도 `s` 쓰기를 거부한다. 로그인 복귀의 `loginAttempt`(아래)도 같은 예약 키이며 같은 곳에서 거부한다.

state 모드는 숨김 분리와 `apHidden` 복원을 끈다. 모든 페이지 조건을 담은 v1 주소로 ID를 계산하고, 현재 히스토리 항목에 `apAddr`를 저장한다. 사용자와 배포 단위의 로컬 캐시·쓰기 대기열은 최대 500항목·1 MiB이며 로그아웃 때 지운다. 연속 replace는 같은 항목의 마지막 주소를 저장한다. 실패한 쓰기는 간격을 두고 재시도하며 다음 로드, 네트워크 재연결, 페이지 숨김 때도 대기열 처리를 시작한다. 새로 적용한 주소의 ID가 이미 저장되어 있어도 다시 저장해 만료를 연장한다. 히스토리 읽기는 갱신 쓰기를 만들지 않는다.

`AddressStateStore`의 쓰기와 열기는 전달받은 `AbortSignal`이 취소되면 실제 요청을 중단하거나 완료하고 호출을 거부한다. 이미 취소된 신호를 받으면 요청을 시작하지 않는다. Kernel은 같은 저장소에 진행 중인 쓰기를 최대 4건으로 제한한다. 쓰기 시작 후 10초가 지나면 취소 신호를 보내고, 저장소가 신호를 무시하더라도 실제 요청이 끝날 때까지 슬롯을 유지한다. «주소 복사»는 갱신 대기 중인 주소의 새 저장 응답을 기다리고, 슬롯 대기 시간을 포함해 복사 요청 후 10초 안에 저장이 확인되지 않으면 실패한다. 복사한 주소에는 브라우저의 fragment를 붙이며, 저장을 기다리는 동안 fragment가 바뀌면 해당 복사 요청을 취소한다. Fragment는 저장 데이터와 ID 계산에서 제외한다.

열 때는 히스토리 항목, 로컬 캐시, 서버 순으로 찾는다. 서버 응답 전에는 별칭 이동, 기본값 채움, 메뉴 조회를 기다린다. 저장소의 열기 성공 값은 `{ href }`다. Kernel은 표시 경로와 저장 경로를 별칭 해석 뒤 비교하고 Registry에서 메뉴를 찾아 접근 권한을 확인한 뒤 같은 항목을 갱신한다. 메뉴가 없거나 접근할 수 없으면 저장소가 `unavailable`을 반환한 경우와 같은 처리를 한다. state 모드에서 유효한 v1 메뉴 주소를 열면 기존 항목을 `?s=` 주소로 바꾸고 fragment를 유지한다. 비어 있지 않은 쿼리에서 `v`를 생략했다면 검증 뒤 쌍의 순서를 유지하며 명시적 `v=1`을 붙인다. UTF-8 기준 64 KiB를 초과하는 주소는 주소창에 v1 주소로 남고 «주소 복사»는 그 주소를 사용한다. «현재 조건 공유»에는 §11의 기존 길이 제한과 안내를 적용한다. `/board` 리다이렉트와 `/share/*` 공유 링크는 주소 변환 대상에서 제외한다.

배포 하위 경로는 주입된 위치 어댑터의 브라우저 경계에서만 붙고 떼며, 앱 내부 URL·`returnTo`·저장 URL은 base 없는 앱 상대 경로다([ADR-0030](../../adr/0030-location-adapter-base-path.md)).
사이드바와 플랫폼 홈의 최근 방문 및 공간의 마지막 화면을 복원할 때, 경로에 짝 없는 UTF-16 서로게이트가 있거나 퍼센트 인코딩을 해석할 수 없는 저장 주소는 메뉴 경로를 확인하기 전에 건너뛴다.

실서버 로그인 복귀 시 호스트 진입점의 `retireAddressStateSession(store, userId)`는 현재 짧은 주소에 해당하는 v1 주소(보이던 철자 그대로)에 배포 경로를 붙여 반환한다. 주소를 읽은 뒤 해당 세션의 진행 중인 쓰기를 취소하고 로컬 캐시와 쓰기 대기열을 지운다. 실서버 조립은 v1 조건을 탭에 한 번만 보관하고 로그인한 사용자가 일치할 때 복원한다. 탭 저장소에 쓸 수 없으면 안내를 확인한 뒤 조건 없이 메뉴로 돌아간다.

**로그인 시도 id (Decided, #3389).** 조건을 탭에 보관할 때마다 무작위 id를 만들어 기록과 `return_to`의 `loginAttempt=<id>`에 함께 넣고, 두 id가 같을 때만 복원한다. 저장소가 막혔다가 풀려도 다른 로그인의 조건은 돌아오지 않는다. 맞는 기록이 없거나 id를 붙인 주소가 서버의 길이 제한(2,048자)을 넘으면 안내하고 조건 없이 연다. 주소에 다른 조건이 있으면 그 조건을 따르고 안내하지 않는다. 호스트는 라우터보다 먼저 `loginAttempt`를 주소에서 지우며, 보관하는 조건에도 넣지 않는다. id는 권한을 주지 않는다. 사용자 일치와 10분 제한은 그대로 확인한다.

새 기록은 이전 빌드가 읽지 않는 저장소 키에 두어, 배포를 되돌려도 다른 로그인에 돌아가지 않는다. 이전 빌드가 남긴 id 없는 기록은 이 변경이 처음 들어간 릴리스에서만 이전 규칙으로 읽고, 다음 릴리스에서 없앤다. 그 뒤에도 열려 있던 이전 화면에서 로그인하면 조건 없이 돌아올 수 있다. 조건이 그대로 담긴 짧은 복귀 주소는 계속 열린다.

**메뉴 경로: 정규 경로와 옛 별칭 (Decided, [ADR-0093](../../adr/0093-canonical-paths-from-space-and-menu-id.md)):** 공간에 속한 그룹의 메뉴 URL은 `/{공간 id}/{메뉴 id 슬러그}` 뒤에 manifest 경로의 `:param` 세그먼트를 순서대로 붙인 정규 경로다(슬러그: `:`→`-`, camelCase→kebab-case, 소문자; 예 `equipment-detail` → `/mars/equipment-detail/:equipmentId`, 모듈 메뉴 `eqv:topview` → `/tools/eqv-topview`).
공간 없는 그룹의 메뉴는 manifest 경로가 정규 경로이고, 플랫폼 홈은 앱이 `createRegistry({ platformHomeMenuId })`로 선언해 `registry.platformHome`으로 읽는다.
지정한 id는 등록된 공간 없는 메뉴여야 하고 정규 경로에 매개변수가 없어야 한다.
공간 없는 메뉴가 `/`를 경로 또는 별칭으로 선언하면 이 옵션이 필수지만, 지정 id가 그 메뉴일 필요는 없다.
manifest 경로가 정규 경로와 다르면 옛 별칭(`MenuMeta.aliases`)이 되고, `createRegistry`가 돌려주는 메뉴는 `path`가 정규 경로이며 `aliases`에 옛 경로가 있어 `pathFor`는 정규 경로만 만든다.
`matchRoute`는 정규 경로와 별칭을 모두 맞추고(정적 세그먼트 우선) `RouteMatch.viaAlias`로 어느 쪽인지 알린다 — `params`는 늘 정규 경로의 파라미터 이름이다.
`safeReturnTo`는 저장된 옛 문자열도 받고 원문을 돌려준다.
Registry는 중복 공간 ID와 모양이 겹치는 정규 경로·별칭을 `RegistryError`로 거부한다. 공간 ID는 Kernel 예약 루트 `board`·`share`·`api`·`auth` 또는 앱이 `createRegistry({ reservedRoots })`에 넘긴 ID 루트와 같을 수 없다(이 앱 목록: `apps/platform-web/src/menus.ts` `APP_RESERVED_ROOTS`).

공간 없는 메뉴 경로·별칭이 공간 ID나 `/board`·`/share`로 시작하면 거부한다. 별칭은 다른 메뉴 정규 경로를 가로챌 수 없고, `matchRoute`는 `/board`·`/share`를 메뉴로 해석하지 않는다.
**옛 `/board` 주소 (Decided, [ADR-0190](../../adr/0190-tabs-reuse-board-model-with-two-lifetimes.md)):** `/board`·`/board?sheet=<id>`는 `mainTabs`가 켜졌으면 저장된 배치([§7 탭 배치](../layout/07-tab-layouts.md))에서 요청→활성 시트 순으로 탭에 열고(`replace`), 꺼졌거나 열 시트가 없으면 홈으로 `replace`한다. 이동 가드를 먼저 묻고, 머무르기를 고르면 홈으로 이동할 수 있는 안내 화면을 남긴다.
별칭 간 중첩은 정적 세그먼트가 우선한다.
**별칭 리다이렉트:** 메인 화면이 별칭(`viaAlias`)으로 열리면 Context 해석 직후 정규 경로로 한 번 `replace`한다(미등록 키·`focus`·`returnTo`·v1 쿼리·해시 그대로). 정규 주소에서는 쓰지 않으며, 별칭 주소에서는 화면 렌더·조회·사용 계측·최근 방문·공간 마지막 화면을 기록하지 않는다. 기간·지표 기본값 채우기는 정규 주소에서 평소처럼 수행한다. 배포 base path는 위치 어댑터 경계에서만 붙는다. 리다이렉트는 권한·Scope를 바꾸지 않는다.
**은퇴한 메뉴 id (Decided, opt-in):** 앱은 `createRegistry({ retiredMenus: [{ id, successor, page?, paths? }] })`로 더는 등록하지 않는 메뉴 id와 그 후속 메뉴를 선언한다. 생략하면 동작은 그대로다. 옛 id의 주소(선언한 `paths`와 후속 메뉴 공간 기준의 `/{공간 id}/{옛 id 슬러그}`)는 후속 메뉴의 별칭이 되어 위 별칭 리다이렉트로 열리고, `page`(후속 메뉴의 보이는 `pageKeys`만, 빈 값 불가) 프리셋은 주소에 그 키가 없을 때만 리다이렉트·`canonicalHref`에서 덧붙는다(`RouteMatch.aliasPage`, 공개 `withPagePreset(search, page)`). `registry.successorOf(id)`는 `{ menu, page, paths }`(`paths`: 옛 주소, 선언한 것 먼저) 또는 null이다. 옆 화면 안에서 옛 주소로 이동해도 같은 프리셋이 붙는다. 저장된 참조도 후속 메뉴로 읽는다: 즐겨찾기와 최근 방문(Kernel, 읽을 때 바꾸고 다음 기록 때 고쳐 쓴다. 후속 메뉴가 경로 파라미터를 요구하는데 옛 주소로 채울 수 없는 최근 방문은 버린다), 저장된 탭 배치의 화면과 그 `이전 화면`(셸, 읽을 때 후속 메뉴로 옮긴다. 저장 params는 그 키를 이름으로 쓰는 옛 주소를 거쳐 후속 메뉴의 파라미터 이름으로 옮긴다). 옛 id로는 계측·최근 방문·공간 마지막 화면이 기록되지 않는다(별칭 주소와 같은 규칙). `createRegistry`는 등록된 id, 중복 id, 등록되지 않았거나 은퇴한 후속 메뉴, 선언되지 않았거나 숨김(`hiddenPageKeys`)인 프리셋 키(리다이렉트는 숨김 쌍을 옮기지 않는다), 빈 값, `/`로 시작하지 않는 경로, 다른 메뉴와 모양이 겹치는 경로를 `RegistryError`로 거부한다.
호환 저장값의 소유권을 확인하는 소비자는 `registry.menus`와 `createRegistry`가 제공하는 전체 `registry.retiredMenuIds`를 사용할 수 있다. 기존 Registry 구현에서 `retiredMenuIds`는 선택 사항이다.
**이 앱의 플랫폼 홈은 정규 `/home`이다:** 홈 메뉴가 `path: '/home'`에 `aliases: ['/']`를 선언하고 `/`는 `/home`으로 옮겨진다.
홈이 필요한 곳(홈 링크, 플랫폼 메뉴의 `홈`, 되돌아갈 곳이 없을 때의 폴백, 홈 화면의 최근 방문)은 `matchRoute('/')`가 아니라 `registry.platformHome`을 읽고, 없으면(`null`) 공간 홈 폴백으로 간다.
**`returnTo`:** 저장된·옛 형식의 `returnTo`(별칭 경로)도 돌아가기 포커스를 받는다 — `pageNavigation.requestReturn`이 두 주소를 정규 형태로 맞춰 비교하고, 저장된 값은 고쳐 쓰지 않는다(`safeReturnTo`는 원래 문자열을 돌려주고 공유·VOC 페이로드는 계속 `returnTo`를 싣지 않는다).
설문은 정규 `/survey`·`/survey/:surveyId/respond`이고 `/surveys…`는 별칭이다(기능 단독 `/surveys…` 주소와 그 파서는 이 경로가 아니라 변하지 않는다).
옛 → 정규 경로 표는 `apps/platform-web/src/__tests__/links/canonical-paths.test.ts`가 조립된 Registry로 검사한다.

**위치 어댑터와 비교:** `PlatformLocation.replace(url, { keepFragment: true })`는 같은 도착의 별칭 리다이렉트·기본값 물질화 때 현재 주소의 fragment를 보존해 한 번의 history replace로 쓴다. 옵션을 생략하거나 false이면 현재 fragment를 이어 붙이지 않는다. 메인 화면의 호환 주소가 경로 매개변수를 페이지 키로 옮기는 등 별칭만으로 표현할 수 없는 변환을 할 때는 `navigate(href, { replace: true, keepFragment: true })`로 같은 히스토리 항목을 갱신할 수 있다. v1과 state 모드에서 주입된 위치 어댑터가 현재 fragment를 붙인다. 옆 화면만 바꾸는 쓰기([§6.5](06-06-analysis-context-cell.md))는 새 항목에도 fragment를 남기며, 이때 `push(url, state, { keepFragment: true })`를 쓴다. 이 옵션을 모르는 위치 어댑터에서는 fragment만 빠진다. 일반 이동과 `keepFragment`를 생략한 replace에는 현재 fragment를 넘기지 않는다. 입력은 base 없는 앱 상대 URL이다. `registry.canonicalHref(href)`는 pathname과 선택적인 query로 된 입력에서 매칭된 별칭만 정규 경로로 바꾸고 query를 그대로 보존한다. 정규 경로 또는 매칭되지 않은 입력은 그대로 반환한다. 비교용이며 검증이나 fragment 처리를 수행하지 않는다.

**Equipment Group / Context Capability (Decided; 공개 표현 Candidate, ADR-0059 확장 Decided 1부 계약·호환 구현):** 메뉴는 Condition과 Selection의 적용/참조/미지원 범위를 선언하고 두 층을 전달·보존한다. 주입된 사용 축 전체와 소속 기준을 유지하며 다른 축으로 역추정하지 않는다. Condition만 있으면 선언한 소속 기준으로 재평가하고, 명시 Selection이 있으면 그 고정 ID 집합을 분석 대상으로 사용한다. 재평가된 Condition에서 빠졌다는 이유로 선택을 자동 교집합·확장·대체하지 않는다. 권한/Scope 검증 실패는 명시적으로 처리한다. 조건 편집 시 기존 선택의 처리 UI는 Candidate이며 조용한 선택 변경은 허용하지 않는다.

**Condition 프리셋(Decided, [ADR-0083](../../adr/0083-condition-presets.md); 필드명 Candidate):** 메뉴가 `conditionPresets`(id·이름·축 id 집합 2개 이상)와 그 id를 담는 page key `conditionPreset`을 선언하면, 커널은 그 메뉴(옆 화면이면 그 화면)의 조회 투영과 조회 신원에서 Condition을 **활성 프리셋의 축만** 남긴다(남는 축이 없으면 `null`). 프리셋은 투영만 좁힌다 — 전역 Condition과 URL `equipmentGroup`, 칸 복사, 히스토리 복원은 그대로이고, 프리셋 밖 축의 값은 전역에 남아 다른 메뉴가 쓴다(조회 바가 "이 보기에서 미적용"으로 드러낸다, §11). Apply 메뉴에서 프리셋 전환은 초안 page만 바꾸므로 조회 0회이고 적용이 1회다. live 메뉴에서는 전환이 곧바로 투영을 바꾼다. **진입 규칙(ADR-0083 보충):** page 값이 없으면 활성 프리셋은 현재 Condition의 비어 있지 않은 축을 모두 포함하는 **첫 선언 프리셋**이고, 그런 프리셋이 없으면 선언된 기본값이다. page 값이 있으면(알 수 없는 id는 기본값) 그것이 이긴다. 판정은 주소(전역 Condition + page)만으로 정해지므로 히스토리·새로고침에서 같다.

**`equipmentGroup` v1 호환 확장(Decided):** URL 버전을 올리지 않는다. 새 표현은 배열 맵 `{"stgroup":["A"]}`이고 serializer는 배열 맵만 쓴다. v1 tag는 축 이름을 모르는 구조 규칙으로 읽는다(SDK에 구체 축 이름을 두지 않는다는 사용자 규칙). 문자열 `axis`가 있는 객체는 v1 tag이며, 정확히 `{axis: X, id: Y}`인 문자열 쌍은 `{[X]: [Y]}`로 읽는다. `id` 없이 문자열 필드가 하나 이상 있으면 각 필드 이름을 축으로 하는 단일값 배열 맵으로 읽고, 그 밖의 tag 모양은 `invalid_condition`이다. 이 구분을 위해 축 id `axis`는 예약한다. 기존 Maker+Model 두 ID도 필드 이름에 따라 `{maker:[X], model:[Y]}`로 읽어 AND 의미를 보존한다. 단일축 소비자는 같은 한 값 조건으로 동작해야 한다. `membershipBasis=asOf`는 §6.1의 이력 지원 검증을 거치며 생략은 current다. 미주입 축은 오류로 거부하고 검증된 조회에 쓰지 않는다. 주입된 축이 대상 메뉴에서 미지원인 경우는 전체 Condition과 기준을 보존하고 미적용으로 표시한다. 옆 화면으로 열 때도 Condition 전체와 기준을 함께 전달하며 칸 소유권([ADR-0049](../../adr/0049-analysis-context-belongs-to-a-pane.md))은 유지한다.

