### 6.1 식별자와 URL 소유 상태 (Decided)

- 목적지 객체 식별자와 전달하는 분석 Context를 분리한다. `(equipmentId, entityType, anchor)`는 **occurrence 전용 식별키**다. `anchor`는 파서의 RecordSequence를 담은 **불투명 숫자 문자열**이다([ADR-0094](../../adr/0094-occurrence-anchor-is-record-sequence.md)). 시각으로 해석하지 않고, 숫자로 비교·정렬하지 않으며, 한 `equipmentId` 안에서 같음만 비교한다(설비가 다르면 같은 값도 다른 occurrence). 안정 범위: 같은 입력을 같은 순서로 처음부터 처리하면 같은 값이고, 체인을 다시 만들거나 재처리하면 바뀔 수 있다. 그때 저장된 링크는 기존 `missing` 응답을 받으며 새 상태는 없다. occurrence 상세는 시작 시각을 키와 별도 필드로 받아 표시한다. `lotId` 같은 업무 ID는 occurrence 검색 보조이며 anchor 없는 occurrence 조인에 쓰지 않는다.
- Site가 활성 Scope에서 확립된 상태에서 설비 마스터의 객체 키는 `equipment_id` 하나다(전역 유일 ID, Site 규칙은 [ADR-0153](../../adr/0153-upstream-target-routing-and-declared-connectors.md), 원 근거 [ADR-0004](../../adr/0004-site-is-db-partition-not-column.md)). EquipmentID로 Site를 추정하지 않는다. VOC는 `vocId`, 지표는 `metricId`와 `metricVersion`으로 식별한다. 도메인 객체에 occurrence 키를 강제하지 않는다.
- URL은 요청한 `scopeId`, `from`/`to`, `roomNames`, `lineNames`, `prcGroups`, `equipmentGroup`(Condition)와 `membershipBasis`(소속 기준), `selectedEquipmentIds`(Selection; 기존 `equipmentIds` 대응), `lotIds`, `ppid`, `recipeIds`, `metricId`/`metricVersion`, 해당 화면의 탭/저장된 조회조건 식별자 및 해당하는 경우 occurrence anchor를 소유한다(anchor는 숫자 문자열이다 — 시각 형식 검사와 "초 단위만 연다"는 규칙은 이 키에 적용하지 않고, 구문은 정규형 10진 `/^(0|[1-9][0-9]{0,18})$/`뿐이다). 공개 필드명·조건 인코딩은 별도 결정이 없으면 Candidate다. `equipmentGroup` 맵 확장과 `membershipBasis`는 ADR-0059에서 Decided로 정했다(#552 1부 계약·호환 구현). 객체 ID는 목적지 경로/계약에 따라 별도로 전달한다.
- **`lotIds` / `ppid` / `recipeIds`(필드명 Candidate, 축은 Decided)**: Lot은 논리적 묶음, Job은 실행 인스턴스이며 1:1이 아니다. PPID는 LEH `FlowId`, Recipe(`prc_name`)는 PRC `RecipeId`다. Recipe를 Lot 전체의 고정값으로 가정하지 않는다. `lotIds`/`recipeIds`는 집합 정규화, `ppid`는 단일값 후보로 등록한다. Operation은 v1 필터/URL 축에서 제외한다. Recipe 필터가 Job 전체를 포함할지 매칭 PRC 구간만 포함할지는 **Candidate / 메뉴별 정의**이며 Kernel이 강제하지 않는다.
- **Equipment Group 두 층(Decided, 2026-10-21 — [ADR-0059](../../adr/0059-app-injected-equipment-axes-and-condition.md); #552 1부 계약·호환 구현)**: Condition은 앱이 주입한 axisId → 비어 있지 않은 value-id 배열의 맵이다. 서로 다른 축은 AND, 같은 축의 값은 OR이며 축 부재는 그 축 무제약이다. `equipmentGroup`은 단일 JSON 값으로 유지한다. Line·PRC 그룹은 Condition 축이 아닌 독립 전역 집합 키 `lineNames`/`prcGroups`다(2026-10-21 사용자 정정 — 소유자 #552·#513). v1 Maker+Model은 maker/model 단일값 AND 맵으로 읽는다(2026-10-21 구현에서 확정 — 코디네이터 결정, 사용자가 되돌릴 수 있음). Selection `selectedEquipmentIds`는 명시적으로 고른 **고정 EquipmentID 집합**이다. 조건만 선택했다고 결과 전체를 자동 물질화하지 않는다. [ADR-0002](../../adr/0002-stgroup-materializes-to-equipment-ids.md)의 두 층 분리는 유지한다.
- **주입 축과 소속 기준(Decided, 2026-10-21; #552 1부 계약·호환 구현)**: 앱은 안정 `id`, 표시 `label`, `membershipHistory: boolean`, 선택적 `dependsOn` descriptor를 공급한다. 플랫폼은 닫힌 축 union 대신 axis-id 문자열을 주입 descriptor에 대조한다. 공개 API는 특정 업무 시스템·SQL·SP 구조를 모른다. `membershipBasis` 부재는 `current`(지금 소속), `asOf`는 그 시점 소속이다. 사용한 모든 축이 이력을 지원해야 `asOf`가 유효하고 아니면 거부한다(자동 current 전환 금지). 사용자가 기준을 고르며 서버가 소속 이력을 공급한다. `dependsOn`은 주입 축 id 또는 예약된 전역 공정 키 `roomNames`만 가리킨다. `roomNames`는 독립 집합 키인 동시에 의존 트리의 루트가 될 수 있다. 의존 축은 서버가 선택한 부모 값 안에서 평가하며 클라이언트가 자식 값을 조용히 지우지 않는다. `dependsOn`은 «대상» 창의 분류 배치에 영향을 주지 않는다. 배치와 값 개수 규칙은 [components.md §Platform Component](../components/13-10-01-fileattachbutton.md#platform-component)의 `FacetedSetDialog`를 따른다(#2600).
- **Line / PRC 그룹(Decided, 2026-10-21 사용자 정정 — 소유자 #552·#513):** `lineNames`/`prcGroups`는 Site에 묶인 독립 집합 키이며 Scope 변경 때 지운다. 같은 변경(`setGlobal`)에 값을 함께 준 Site 묶음 키는 지우지 않고 옛 값만 지운다(`resolveLink`와 같다). Site에 묶인 Context 키 전체는 `roomNames`·`line`·`prcGroup`·`condition`·`selection`·`lot`·`recipe`·`ppid` 여덟 개이고, 코드 원본은 `@ap/contracts`의 `SITE_BOUND_CONTEXT_KEYS`다(mock 어댑터·Kernel의 Scope 변경 정리가 읽고, 실서버는 같은 목록의 사본을 `vocab.json`과 대조한다). 부재는 무제약, `lineSelection=none`/`prcGroupSelection=none`은 명시 공집합이고 ID와 표식을 함께 쓰면 오류다. Line은 room_name에 걸칠 수 있으며 권한 수준이 아니므로 Scope·room grant 외 별도 grant를 요구하지 않는다. `membershipBasis=asOf`는 Condition 또는 PRC 그룹이 있을 때만 유효하다. PRC 그룹은 서버 소속 이력 지원 키이고 Condition은 사용 축 전체의 이력 지원을 검증한다. 기준은 Condition·PRC 그룹과 함께 복사·투영하며 두 값이 모두 없으면 serializer가 기준도 생략한다.
- **room_name은 Global Context(Decided)**: 공개 집합 키 후보는 `roomNames`이며 도메인 값 `room_name`과 매핑한다. 요청 Scope 안의 조회 범위를 좁히며 권한을 부여하지 않는다. 집합 정규화/공집합 규칙을 따르고 Page Filter `processIds`를 별도로 만들지 않는다.
- **page-owned URL 키의 예시로 `granularity`(Candidate 필드명, Decided — 메커니즘)**: 조회 기간(`from`/`to`)과 집계 단위(시간별/일별/주별로 뭉쳐 보기)는 다른 축이다. 모든 메뉴가 집계 단위 선택을 갖는 게 아니므로 전역 Context Bar가 아니라 `metricId`+`metricVersion` 쌍과 같은 방식으로 화면마다 선언·등록하는 page-owned 계약으로 둔다. 값 후보: `hour`/`day`/`week`.
- 드릴의 대안 나누기 기준은 메뉴의 page-owned 키에 둔다(§6.4).
- 딥링크 왕복은 조회조건·명시 선택·지표 버전을 재현한다. live Condition은 재방문 시 선언한 소속 기준의 멤버/매칭 결과를 재평가하므로 대상 집합이 달라질 수 있음을 표시한다. Selection은 고정이며, 지연 완료·마스터 정정으로 숫자는 달라질 수 있으므로 결과에는 계산 기준시각을 표시한다.
- 차트 줌과 출력 미선언 Brush는 로컬 상태다. 선언한 분석 선택 출력은 메뉴 URL에 기록한다. 전역 기간과 설비 선택은 «분석 구간으로 적용»이나 «다음 분석»의 «조건으로»처럼 사용자가 명시적으로 적용할 때만 바뀐다([Chart §16](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175-2732)).
- **분석 선택 ([ADR-0175](../../adr/0175-chart-selection-feeds-next-analysis.md), #2732)**의 URL 키는 패널 출력 또는 `analysisSelectionInbound`에 선언한 메뉴 page key다. `set`은 빈 값과 중복을 뺀 최대 50개 값을 선택 순서대로 반복 키에 쓰고, `range`는 비어 있지 않고 `/`가 없는 끝점 두 개를 `from/to` 한 값으로 쓴다. 시간 끝점은 메뉴가 §6.3 형식으로 제공한다. 행 묶음은 화면에만 둔다.
- 미지원 Context는 조용히 버리지 않고 적용되지 않음을 표시한다(모든 키가 `unsupported`인 화면은 바를 그리지 않는다, §11). 보존·재적용 방식은 §6.4를 따른다.
- 긴 주소를 위한 `savedViewToken` 예약은 주소 상태 키 `s`로 대체한다(§6.4, [ADR-0180](../../adr/0180-address-bar-state-id.md)). 저장된 뷰는 §21과 ADR-0092, 별도 공유 링크는 §11을 따른다.

**URL/JSON 케이싱과 매핑 소유 (Decided):** URL·JSON 공개 필드명은 camelCase, DB는 해당 스키마 관례(snake_case)를 유지한다. 컬렉션은 URL 반복 키(`equipmentIds=A&equipmentIds=B`), JSON은 배열로 직렬화한다(콤마 결합은 ID의 예약문자와 충돌할 수 있어 채택하지 않는다). 공개 계약(이름·타입·카디널리티·버전·지원 Context·page-owned 키 등록)은 플랫폼 Kernel이 소유하며 클라이언트 라우터와 서버 요청 검증은 같은 산출물을 소비한다. SQL 컬럼/조인/계산식 매핑은 서버 소비 계층이 소유하고 공개 필드가 DB 컬럼과 1:1이라고 가정하지 않는다. 구현 형식은 Zod 스키마 → JSON Schema(2020-12) 산출물이다(Decided, [ADR-0096](../../adr/0096-contract-schemas-zod-source-and-reference-implementations.md)). OpenAPI는 원본이 아니다.

**집합 키 정규화와 공집합 표식 (Decided):** 집합 키(`selectedEquipmentIds`; 기존 `equipmentIds` 대응, `roomNames`, `lotIds`, `recipeIds`)가 URL에 부재하면 해당 명시 집합의 제약은 없다(Scope·권한·다른 조건·조회량 제한은 유지). Selection 부재는 Condition이 있을 때 그 소속 기준의 평가 결과 전체를 조회한다는 뜻이지 Condition까지 무제약으로 바꾸는 뜻이 아니다. 유효 ID 1개 이상이면 선택 집합이며 중복은 제거하고 순서는 무의미하다(정규 URL은 Unicode 코드 포인트 사전식 정렬, trim/대소문자 변환/유니코드 정규화로 서로 다른 ID를 합치지 않는다). 빈 문자열/공백만 있는 ID는 형식 오류다(반복 키는 항목이 0개면 키 자체가 사라지므로 `equipmentIds=`는 "빈 ID 1개"이지 "선택 0개"가 아니다). **명시적 공집합**은 집합 키마다 등록되는 단일값 표식으로 표현한다(필드명 Candidate, 예: Selection 집합의 `equipmentSelection=none`). 표식만 있으면 명시적 공집합, ID 키와 표식이 동시에 있으면 오류다. 공집합을 지원하는 메뉴는 나머지 요청이 유효할 때 `outcome=empty`로 처리하고, 공집합 때문에 잘못된 Scope/기간을 성공으로 바꾸지 않는다. **미지원 메뉴는 공집합을 미적용으로 보존할 뿐 자기 결과를 강제로 empty로 만들지 않는다.** 표식과 ID 집합은 한 논리 Context로 함께 전달·제거한다.

**Condition의 null / 빈 배열(Decided, 2026-10-21; #552 1부 계약·호환 구현):** 내부 `condition=null`은 URL `equipmentGroup` 부재이며 축 제약 없음이다. 맵 `{}`도 제약 없음으로 정규화해 키를 생략한다. URL의 JSON `null`·배열, 맵의 축 값 `null`·`[]`·빈 ID는 `invalid_condition`이며 보정하지 않는다. 값 배열은 기존 ID 집합처럼 중복 제거·정렬하되 ID를 변형하지 않는다. Condition 축에는 명시적 공집합 표식을 만들지 않는다. 기존 `roomNames=null`/`selection=null`은 키 부재, `[]`는 각각 `roomSelection=none`/`equipmentSelection=none`을 뜻한다. 이 변경은 다른 기존 집합 키의 표식도 바꾸지 않는다.

**단일값 키 중복 (Decided):** `scopeId`/`from`/`to`/`v`/`equipmentGroup`/`membershipBasis`/`ppid`/`metricId`/`metricVersion`/목적지 객체 ID 등 카디널리티 1인 키가 반복되면 같은 값이어도 형식 오류다. 클라이언트와 서버가 첫 값/마지막 값을 다르게 해석하는 것을 금지한다.

**page 키의 카디널리티와 숨김 (Decided, 2026-11-01; ADR-0105):** page 키는 기본적으로 단일값이라 같은 키가 두 번 나오면 `duplicate_page_key`다.
메뉴가 `MenuMeta.repeatedPageKeys`(`pageKeys`의 부분집합)로 선언한 키만 컬렉션을 항목당 한 쌍으로 쓴다(순서 보존).
`pageParams(key): string[]`(없으면 `[]`)와 `setPage`의 배열 값(`[]`·null은 키 제거, 선언 없는 키에 두 값 이상을 쓰면 `RangeError`)이 이를 읽고 쓴다.
`repeatedPageKeys`·`hiddenPageKeys`가 `pageKeys` 밖이거나 한 목록에서 두 번 나오면 `createRegistry`가 거부한다.
carry set과 `contextResetKeys`는 이 키들을 그대로 가리킬 수 있다.
v1 모드에서 `MenuMeta.hiddenPageKeys`(`pageKeys`의 부분집합)로 선언한 키는 **본 화면의 주소창에 나타나지 않는다.** 이 키가 든 주소가 들어오면(첫 로드, 내비게이션, 공유 링크) Kernel이 page 쌍으로 검증하고, 그 history entry의 `history.state`(`{ apHidden: { v: 1, pairs } }`, 다른 state 필드는 건드리지 않는다)에 두며 주소를 같은 entry에서 `replace`로 다시 쓴다(entry를 더하지 않는다). state 모드의 동작은 [§6.4](06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)를 따른다.
`page`·`pageParam(s)`은 보이는 쌍과 숨은 쌍을 함께 돌려준다.
v1 모드에서 숨은 키를 `setPage`로 쓰면 주소가 같은 새 entry(push, `replace` 옵션이면 같은 entry)가 만들어지고 state가 새 쌍을 싣는다.
v1 모드에서는 새로고침 때 `history.state`로, 뒤로/앞으로 이동할 때 해당 entry의 state로 숨은 쌍을 복원한다. 다른 메뉴로 가면 숨은 쌍은 따라가지 않는다(page 상태는 entry 단위).
`contextResetKeys`와 드릴 reset은 숨은 키에도 적용한다.
공유 링크(`현재 조건 공유`, VOC 재현 링크)와 저장된 메뉴 뷰는 숨은 쌍을 싣는다. `현재 조건 공유`의 4,000자에는 숨은 쌍도 포함한다. 넘으면 §11에 따라 공유 스냅샷을 발급하고, 저장소가 없으면 길이 초과를 알린다.
칸·보드 칸은 주소창이 없으므로 숨은 키도 칸 자신의 page 상태(칸 query)에 다른 page 키처럼 둔다.
v1 모드에서 주소창 복사와 북마크, 주소로 연 새 탭은 숨은 키를 싣지 않는다(공유 버튼과 저장된 뷰는 싣는다).
v1 모드에서 `returnTo`는 보이는 주소만 가리킨다.
출발 화면의 숨은 쌍은 주소에 싣지 않고 세션 저장소(`sessionStorage`, 이름 공간·버전 2·크기 상한, 보이는 출발 주소가 키)에 그 쌍을 남긴 사용자 id·배포(origin + base path)·메뉴 id와 함께 맡겼다가, 사용자가 반환 링크를 따라 갈 때 셋이 모두 지금과 같을 때만 도착 메뉴가 선언한 숨은 키로 검증해 새 entry의 state로 되살린다.
저장에 실패하면 그 반환에서는 아무것도 되살리지 않는다(fail closed).
저장소를 쓸 수 없으면 숨은 쌍은 버려지고 주소에는 어떤 경우에도 나타나지 않는다.
반복 키는 carry set 이동에서 전체 순서 컬렉션이 따라가고(멤버끼리 반복 여부가 같아야 하며 Registry가 검사), 저장된 뷰·질의 이력은 키 안의 값 순서를 보존하며, 반복 키는 드릴 단계·`conditionPreset` 키·`navViews` 프리셋 키와 겹칠 수 없다.
`ModuleHost.pages`는 반복 키를 지원하는 호스트만 주는 선택 능력이다([ADR-0053](../../adr/0053-host-module-contract-v1.md) 개정).

**설비·공정 대상 page 키 (#1429):** 메뉴가 `MenuMeta.subjectPageKeys`(`{ <종류>: 선언된 단일값 pageKeys 키 }`)로 대상 키를 선언하면 셸이 그 현재 값을 `AnalysisActionsProps.subject`로 넘긴다. 종류(`equipment`, `process`, `lot` 등)는 메뉴가 이름 붙이며 SDK는 닫힌 목록을 두지 않는다. SDK는 종류가 식별자(`/^[a-z][a-zA-Z0-9]*$/`)인지, 키가 선언된 단일값 page 키인지만 검사하고 반복 키는 거부한다. 식별자 검사의 이유: 종류가 `AnalysisActionsProps.subject`의 객체 키가 되므로 `__proto__` 같은 키와 자유 텍스트 키를 막는다(데이터 무결성). 소비하는 기능은 아는 종류만 읽고 나머지는 무시한다.

**전역 지표 Context: `metricId` + `metricVersion` 쌍 (Decided):** v1의 전역 지표 Context는 단일 `metricId`와 단일 `metricVersion`의 쌍이다. 두 필드는 공개 스키마에 함께 등록하고 함께 보존·적용·제거한다(전역 반복 키나 지표별 맵은 v1에 없음). 완성/초기화 불변식:
  - query에 둘 다 있음 → 완성된 전역 Context. 서버가 그 `metricId`에 그 `metricVersion`이 속하고 유효한지 검증하고, 실패하면 오류로 처리하며 최신 버전으로 대체하지 않는다.
  - query에 ID만 있음 → 초기화를 선언한 진입점에서만 미완성 입력으로 허용하고, 서버가 확인한 발행 버전을 URL에 기록한 뒤 조회한다. 확인 불가면 선택 상태, 초기화 미지원 경로는 계약 오류다.
  - query에 버전만 있음 → 목적지 경로 계약이 소유 `metricId`를 유일하게 정의할 때만 경로 ID를 query로 복사해 쌍을 완성한다. 세션·이전 화면·화면 이름으로 ID를 추정하지 않는다.
  - query에 둘 다 없음 → 전역 지표 Context 없음. 경로가 지표 하나를 유일하게 식별하고 초기화를 선언했다면 물질화 가능하고, 아니면 선택 상태다.
  - 목적지 객체의 지표 ID와 전역 `metricId`는 역할이 다를 수 있다(지표 A 문맥을 들고 지표 B 상세로 이동). 목적지 객체 ID로 전역 쌍을 몰래 덮어쓰지 않는다. 같은 지표를 요구하는 경로인데 ID가 다르면 오류다.
  - Context Link helper는 대상이 **동일한 `metricId`의 해당 버전**을 조회에 쓸 때만 쌍을 적용한다. 다른 지표·미지원 메뉴는 쌍을 보존하되 미적용으로 표시한다. 사용자가 명시적으로 바꾸거나 제거할 때만 쌍 전체를 변경한다.
  - 여러 지표 버전이 필요한 화면은 page-owned 계약으로 선언·등록·검증한다. 전역 단일값을 모든 위젯의 버전으로 확대 해석하지 않으며, 같은 지표에 전역 값과 page-owned 값이 상충하면 오류로 처리한다(묵시적 우선순위 없음).

**줌 vs 명시적 구간 적용, v1 소수초 처리 (Decided):** v1에서 URL/전역 Context로 적용되는 구간은 초 정렬 `[from, to)`뿐이다. 판정 기준은 구간 길이가 아니라 **선택한 양 경계가 초에 정렬돼 있는가**다. 미정렬이면 외향 정렬(시작은 이전 초로 내림, 끝은 다음 초로 올림) 미리보기를 보여주고 사용자가 확인해야 URL/전역 Context가 바뀐다. 확인 전에는 조회·URL을 바꾸지 않고, 취소하면 로컬 브러시만 유지한다. v1은 소수초 정확 구간 공유를 지원하지 않는다.

