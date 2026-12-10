### 페이지 조건 레이어 (Candidate, #2337; 필드명 Candidate)

`MenuMeta.pageConditions`는 메뉴 소유 페이지 조건을 JSON으로 선언한다. `categories` 선언 순서가 레이어·요약 순서다. 범주는 `{ id, label: Text, disabled?: { reason: Text }, required?: true, kind }`이며 id는 `^[a-z][a-zA-Z0-9]*$`다. 선택적 `sections: { id, label: Text, categories: string[] }[]`는 범주 id의 시각적 묶음만 선언한다. `disabled`는 표시하되 편집하지 않는 상태다. 관리·카탈로그는 기존 표 필터 계약을 따르므로 이 선언을 받지 않는다.

| `kind.type` | 선언 |
| --- | --- |
| `select` | `key`, `options`, 선택 `default: string` |
| `multi` | 반복 `key`, `options`, 선택 `absent: 'all'`(키 없음 = 모든 옵션 체크로 읽음; 기본은 키 없음 = 제약 없음·체크 0개) |
| `search` | 단일 `key` |
| `range` | 단일 `key`, 선택 `unit: Text`, `min`, `max`, `step` |
| `date` | 단일 키 `from`, `to` |
| `groupedChecks` | `source: EndpointId`, `lists: { id, key, label: Text }[]`; 각 key는 반복 키 |
| `tree` | 반복 `key`, `source: EndpointId`, `value: 'leaves'`(지정 잎만) 또는 `'nodes'`(지정 노드와 자손) |

`options`는 `{ static: { value, label: Text }[] }` 또는 `{ endpoint: EndpointId }` 중 하나다. `EndpointId`는 기존 `EndpointSpec.id`와 같은 열린 문자열이다. Registry의 선택 입력 `endpoints: { id, menuId }[]`가 소유권 근거이며 참조한 id는 목록에 정확히 한 번 있고 해당 메뉴 소유여야 한다. 이 입력은 권한 부여가 아니며 서버의 요청별 검증을 대신하지 않는다. 트리 데이터는 새 프로토콜 없이 `HierarchySource`/`HierarchyPage`를 쓴다.

Registry는 범주 id 중복·잘못된 id, 빈 ko/en 라벨(비활성 이유·옵션·목록·섹션 포함), 선언되지 않은 page key, 두 범주 또는 두 목록이 같은 키를 소유하는 경우, 드릴 level·carry set 키, kind와 `repeatedPageKeys`의 불일치를 거부한다. 범위의 경계는 유한수이고 min ≤ max, step은 양수여야 한다. 정적 옵션 값은 비어 있지 않고 중복이 없어야 하며 정적 select 기본값은 그 옵션 중 하나다. 섹션은 존재하는 범주만 한 번씩 묶는다. `required`는 Apply 메뉴에서 기존 `query.required.page`에 범주의 모든 키를 합치며 기존 선언 객체를 변경하지 않는다. 같은 키의 필수 라벨은 범주 선언이 소유한다. 선언이 없는 메뉴의 Registry 출력·URL은 그대로다.

옵션 응답은 `PageConditionOptionsResponse { options: { value, label: Text, disabledReason?: Text }[], truncated?: boolean }`, 묶음 응답은 `PageConditionGroupedOptionsResponse { groups: { id, label: Text, lists: Record<listId, option[]> }[] }`다. 값은 범주 전체(다른 group/list 포함)에서 유일하다. 타입은 `@ap/contracts`, 대응 Zod 및 JSON Schema는 `@ap/contract-schemas`에 둔다.

범주끼리는 AND, multi·목록 내부 값은 OR, 서로 다른 목록 키는 AND다. 범주 간 OR·NOT·저장된 조합은 제공하지 않는다. 전역 Context는 편집하지 않는다. 레이어 ADR(S0)과 UI·메뉴 도입은 이 Candidate 선언의 범위 밖이다.

